"""Join 10 Hz output pixels to decoded input frames, never to the sampler's PTS."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from fractions import Fraction
import json
import os
import re
import select
import subprocess
from tempfile import NamedTemporaryFile, TemporaryFile

from engine_lab.source_clock import SourceClock, Stamp
from .media import MediaError, _run, np


@dataclass(frozen=True)
class FileFrame:
    """(stamp.source, source_index) identifies one observation even if fps repeats it."""
    playback_t: float
    source_index: int
    stamp: Stamp
    bgr: np.ndarray


@contextmanager
def _child(args, movie):
    # Diagnostics never compete with raw pixels for pipe capacity.
    with TemporaryFile() as log, subprocess.Popen(args, stdin=movie, stdout=subprocess.PIPE,
                                                  stderr=log, bufsize=0) as proc:
        try:
            yield proc, log
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait()


def _check_exit(tool, proc, log):
    if proc.returncode or log.tell():  # ffprobe can report decode errors with exit 0 at -v error.
        log.seek(max(0, log.tell() - 2000))
        raise MediaError(f"{tool} failed ({proc.returncode}): {log.read().decode(errors='replace')}")


def _original_stamps(movie, stopped, clock, require_continuous):
    args = ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
            'frame=pts:stream=time_base:format=start_time', '-of', 'json', 'fd:']
    with _child(args, movie) as (proc, log):
        while not stopped():
            try:
                output, _ = proc.communicate(timeout=.1)
            except subprocess.TimeoutExpired:
                continue
            _check_exit(args[0], proc, log)
            data = json.loads(output)
            timebase = tuple(map(int, data['streams'][0]['time_base'].split('/')))
            stamps = []
            for row in data['frames']:
                if stopped():
                    return
                stamps.append(clock.observe(pts=row.get('pts'), timebase=timebase))
            if require_continuous and stamps:
                # Epochs cover even originals that fps=10 never emits, including the tail.
                if stamps[-1].epoch != 0:
                    raise MediaError('Discontinuous file capture clock.')
                # Output #0 is video-relative; reject ambiguous container playback origins.
                origin = data.get('format', {}).get('start_time')
                if origin is None or abs(Fraction(origin) * 1_000_000 - stamps[0].capture_us) > 1:
                    raise MediaError('Unverified video seek origin.')
            return stamps


def _read_bytes(pipe, size, stopped):
    frame = bytearray()
    while len(frame) < size and not stopped():
        if select.select([pipe], [], [], .1)[0]:
            chunk = pipe.read(min(size - len(frame), 65536))
            if not chunk:
                break
            frame.extend(chunk)
    return frame


def _read_picture(pipe, stopped):
    # FFmpeg's P6 encoder prefixes its actual output dimensions, after autorotation.
    header = bytearray()
    while header.count(b'\n') < 3 and len(header) < 64:
        byte = _read_bytes(pipe, 1, stopped)
        if not byte:
            if not header or stopped():
                return None
            break
        header.extend(byte)
    geometry = re.fullmatch(rb'P6\n([1-9][0-9]*) ([1-9][0-9]*)\n255\n', header)
    if not geometry:
        raise MediaError('Invalid or incomplete FFmpeg picture header.')
    w, h = map(int, geometry.groups())
    raw = _read_bytes(pipe, w * h * 3, stopped)
    if stopped():
        return None
    if len(raw) != w * h * 3:
        raise MediaError('Incomplete RGB frame.')
    rgb = np.frombuffer(raw, np.uint8).reshape(h, w, 3)
    return rgb[:, :, ::-1].copy()  # Keep the public BGR array contiguous.


def _finish(proc, log, rows, stopped):
    while not stopped():
        try:
            proc.wait(timeout=.1)
        except subprocess.TimeoutExpired:
            continue
        _check_exit('ffmpeg', proc, log)
        if rows.readline():
            raise MediaError('Output mapping without pixels.')
        return


def _check_file(movie, original):
    now = os.fstat(movie.fileno())
    if (not os.path.samestat(now, original) or now.st_size != original.st_size
            or now.st_ctime_ns != original.st_ctime_ns):
        raise MediaError('File changed since its metadata was probed.')


def read_frames(source, stopped, max_gap_us, require_continuous):
    # One open, seekable input shared by both passes; renaming a path cannot redirect a pass.
    with source.path.open('rb') as movie:
        _check_file(movie, source._file_stat)
        stat = source._file_stat
        clock = SourceClock(f'file:{stat.st_dev}:{stat.st_ino}:{stat.st_ctime_ns}:v:0', max_gap_us=max_gap_us)
        stamps = _original_stamps(movie, stopped, clock, require_continuous)
        if stopped() or stamps is None:
            return
        if require_continuous:
            source._playback_map = PlaybackMap(stamps)
        movie.seek(0)
        with NamedTemporaryFile() as rows:
            args = ['ffmpeg', '-v', 'error', '-xerror', '-i', 'fd:', '-map', '0:v:0', '-an',
                    '-vf', 'fps=10', '-stats_mux_pre', rows.name, '-stats_mux_pre_fmt', '{n} {ni}',
                    '-c:v', 'ppm', '-pix_fmt', 'rgb24', '-f', 'image2pipe', 'pipe:1']
            with _child(args, movie) as (proc, log):
                n, previous = 0, -1
                while not stopped():
                    bgr = _read_picture(proc.stdout, stopped)
                    if stopped():
                        return
                    _check_file(movie, stat)
                    if bgr is None:
                        _finish(proc, log, rows, stopped)
                        return
                    # FFmpeg flushes one stats_mux_pre row before muxing each picture.
                    row = rows.readline().split()
                    if len(row) != 2 or not all(field.isdigit() for field in row):
                        raise MediaError('Missing or invalid output mapping.')
                    number, ni = map(int, row)
                    if number != n or not 0 <= ni < len(stamps) or ni < previous:
                        raise MediaError('Invalid output or source frame number.')
                    previous = ni
                    if require_continuous:
                        source._playback_map.selected.append(ni)
                    yield FileFrame(n / 10, ni, stamps[ni], bgr)
                    n += 1


class PlaybackMap:
    """Keep native clean frames, with the reviewed original visible at every playback tick."""
    def __init__(self, stamps):
        self.stamps = stamps
        self.selected = []

    def clean_ticks(self, start, end):
        lo, hi = round(start * 10), round(end * 10)
        if not (0 <= lo < hi < len(self.selected) and lo / 10 == start and hi / 10 == end):
            raise MediaError('Unverified clean playback interval.')
        previous = None
        for n in range(lo, hi):
            a, b = self.selected[n:n+2]
            tick = (n - lo) * 100_000
            if previous != a:
                yield a, tick
            previous = a
            # Repeats hold their native image. Keep all intervening originals
            # in capture order between the two reviewed images (not at 10 Hz).
            if b > a+1:
                span = self.stamps[b].capture_us - self.stamps[a].capture_us
                last = 0
                if b-a > 100_000:
                    raise MediaError('Too many source frames in one review interval.')
                for i in range(a+1, b):
                    offset = self.stamps[i].capture_us - self.stamps[a].capture_us
                    relative = offset*100_000//span if span else (i-a)*100_000//(b-a)
                    last = max(last+1, min(relative, 100_000-(b-i)))
                    yield i, tick + last


def _tick_expression(ticks, lo, hi):
    """Compact constant-rate runs; branch on frame number for irregular presentation times."""
    if hi == lo + 1:
        return str(ticks[lo])
    step = ticks[lo + 1] - ticks[lo]
    if all(ticks[n] == ticks[lo] + (n-lo)*step for n in range(lo + 2, hi)):
        return f'{ticks[lo]}+(N-{lo})*{step}'
    mid = (lo + hi) // 2
    return f'if(lt(N,{mid}),{_tick_expression(ticks, lo, mid)},{_tick_expression(ticks, mid, hi)})'


@contextmanager
def clean_input(source, start, end):
    with source.path.open('rb') as movie, NamedTemporaryFile(mode='w') as graph:
        _check_file(movie, source._file_stat)
        first, ticks = None, []
        for index, tick in source._playback_map.clean_ticks(start, end):
            if first is None:
                first = index
            if index != first + len(ticks):
                raise MediaError('Noncontiguous clean frame selection.')
            ticks.append(tick)
        if first is None:
            raise MediaError('Empty clean frame selection.')
        count = len(ticks)
        # trim counts decoded pictures in presentation order, including reordered B frames.
        expr = _tick_expression(ticks, 0, count)
        graph.write(f"trim=start_frame={first}:end_frame={first+count},settb=1/1000000,setpts='{expr}'")
        graph.flush()
        # Keep large VFR graphs out of argv. FFmpeg 6 and 9 use different file-option syntax.
        help_text = _run(['ffmpeg', '-hide_banner', '-h', 'long'])
        script_option = '-filter_script:v' if '-filter_script ' in help_text else '-/filter:v'
        duration_us = round((end-start)*1_000_000)
        options = [script_option, graph.name,
                   '-fps_mode', 'passthrough', '-enc_time_base', '1:1000000', '-bf', '0',
                   '-video_track_timescale', '1000000',
                   '-bsf:v', f"setts=duration='if(eq(N,{count-1}),{duration_us}-PTS,DURATION)'"]
        yield movie, options, count
