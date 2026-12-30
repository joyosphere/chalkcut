"""Local FFmpeg media I/O. Camera access happens only in open_camera().

Clean recording is independent of the bounded analysis queue. Unverified live
footage exists only in a bounded compressed RAM ring. Disk is used only after
an explicit authorized export. Native analysis frames preserve small identification markers.
All media and diagnostic exports remain local.
"""
from __future__ import annotations

from collections import deque
from fractions import Fraction
import os
import struct
import json
import math
from pathlib import Path
import queue
import re
import shutil
import signal
import subprocess
import threading
import time
import uuid

import numpy as np

from .camera_join import CameraJoin


class MediaError(RuntimeError):
    pass


def _run(args, *, stdin=None):
    try:
        result = subprocess.run(args, stdin=stdin, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise MediaError(f'Media command unavailable or timed out: {exc}') from exc
    if result.returncode:
        raise MediaError(result.stderr[-3000:])
    return result.stdout


def probe(path):
    data = json.loads(_run(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
                            '-show_streams', '-show_format', '-of', 'json', str(path)]))
    if not data.get('streams'):
        raise MediaError('No video stream found.')
    stream = data['streams'][0]
    numerator, denominator = stream.get('avg_frame_rate', '0/1').split('/')
    rotation = next((int(item.get('rotation', 0)) for item in stream.get('side_data_list', [])
                     if 'rotation' in item), 0)
    width, height = stream['width'], stream['height']
    if rotation % 180:
        width, height = height, width
    return dict(width=width, height=height,
                fps=float(numerator) / max(1, float(denominator)),
                frames=int(stream['nb_frames']) if str(stream.get('nb_frames')).isdigit() else None,
                duration=float(data['format'].get('duration', 0)))


def cameras():
    """Enumerate AVFoundation devices without starting recording."""
    try:
        result = subprocess.run(['ffmpeg', '-hide_banner', '-f', 'avfoundation',
                                 '-list_devices', 'true', '-i', ''], capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise MediaError('Camera enumeration requires FFmpeg with AVFoundation on macOS: ' + str(exc)) from exc
    devices = []
    video = False
    for line in result.stderr.splitlines():
        if 'AVFoundation video devices:' in line:
            video = True
        elif 'AVFoundation audio devices:' in line:
            video = False
        elif video:
            match = re.search(r'\[(\d+)\]\s+(.+)$', line)
            if match and not match[2].strip().startswith('Capture screen'):
                devices.append(dict(id=match[1], label=match[2].strip()))
    return devices


def _terminate(process):
    if process and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)
    if process:
        for stream in (process.stdout, process.stderr, process.stdin):
            if stream:
                stream.close()


def _export(inputs, start, end, dest, *, timing=None, frames=None, stdin=None):
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    temporary = dest.with_name(f'.{dest.stem}-{uuid.uuid4().hex}.mp4')
    try:
        options = timing if timing is not None else ['-ss', str(start), '-t', str(end-start)]
        _run(['ffmpeg', '-v', 'error', '-xerror', '-y', *inputs, *options,
              '-map', '0:v:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
              '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(temporary)], stdin=stdin)
        info = probe(temporary)
        if timing is not None and (info['frames'] != frames or not math.isclose(
                info['duration'], end-start, rel_tol=0, abs_tol=.000001)):
            raise MediaError('Encoded clean does not cover the requested playback interval.')
        if info['duration'] <= 0:
            raise MediaError('Export produced an empty clip.')
        temporary.replace(dest)
    finally:
        temporary.unlink(missing_ok=True)


class FileSource:
    def __init__(self, path):
        self.path = Path(path).expanduser().resolve()
        if not self.path.is_file():
            raise MediaError(f'Video file not found: {self.path}')
        self._file_stat = self.path.stat()
        self._playback_map = None
        self._stamped_readers = set()
        self._stamped_lock = threading.Lock()
        info = probe(self.path)
        self.width, self.height, self.fps = info['width'], info['height'], info['fps']
        self.duration = info['duration']
        self._process = None
        self._closed = False
        self.analysis_width, self.analysis_height = self.width, self.height

    def frames(self, stop_event):
        if self._closed or stop_event.is_set():
            return
        w, h = self.analysis_width, self.analysis_height
        self._process = subprocess.Popen(['ffmpeg', '-v', 'error', '-xerror', '-i', str(self.path),
            '-map', '0:v:0', '-an', '-vf', 'fps=10', '-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1'],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        index = 0
        try:
            while not stop_event.is_set() and not self._closed:
                raw = self._process.stdout.read(w*h*3)
                if not raw:
                    if self._process.wait(timeout=8) != 0:
                        raise MediaError('File decoder failed before EOF.')
                    break
                if len(raw) != w*h*3:
                    raise MediaError('Incomplete decoded frame.')
                yield index / 10, np.frombuffer(raw, np.uint8).reshape(h, w, 3).copy()
                index += 1
        finally:
            _terminate(self._process)
            self._process = None

    def stamped_frames(self, stop_event, *, max_gap_us, require_continuous=False):
        """File-only opt-in; playback seconds are not capture-time evidence."""
        from .file_clock import read_frames
        def stopped():
            return self._closed or stop_event.is_set()

        reader = read_frames(self, stopped, max_gap_us, require_continuous)
        with self._stamped_lock:
            self._stamped_readers.add(reader)
        try:
            while not stopped():
                # close() may arrive on another thread or while the consumer holds a frame.
                with self._stamped_lock:
                    if stopped():
                        return
                    try:
                        frame = next(reader, None)
                    except (OSError, KeyError, IndexError, ValueError) as exc:
                        raise MediaError(f'Invalid file frame input: {exc}') from exc
                if frame is None:
                    return
                yield frame
        finally:
            with self._stamped_lock:
                self._stamped_readers.discard(reader)
                reader.close()

    def export_clean(self, start, end, dest):
        if not all(math.isfinite(v) for v in (start, end)) or start < 0 or end <= start:
            raise MediaError('Clip interval must have finite 0 <= start < end.')
        if end > self.duration + .1:
            raise MediaError('Requested clip extends beyond source duration.')
        if self._playback_map is not None:
            from .file_clock import clean_input
            with clean_input(self, start, end) as (movie, options, count):
                _export(['-i', 'fd:'], start, end, dest, timing=options, frames=count, stdin=movie)
        else:
            _export(['-i', str(self.path)], start, end, dest)

    def close(self):
        self._closed = True
        with self._stamped_lock:
            for reader in self._stamped_readers:
                reader.close()
            self._stamped_readers.clear()
        _terminate(self._process)


def _boxes(data):
    offset = 0
    while offset < len(data):
        if len(data)-offset < 8:
            raise MediaError('Incomplete MP4 box.')
        size, kind = struct.unpack_from('>I4s', data, offset)
        if size < 8 or offset+size > len(data):
            raise MediaError('Invalid MP4 box size.')
        yield kind, data[offset+8:offset+size]
        offset += size


def _fragment_time(moof, timescale=30000):
    """Read decode time and sample durations, not wall-clock arrival times."""
    start = duration = None
    for kind, traf in _boxes(moof[8:]):
        if kind != b'traf':
            continue
        default_duration = 0
        for tag, body in _boxes(traf):
            flags = int.from_bytes(body[1:4], 'big')
            if tag == b'tfhd':
                offset = 8 + (8 if flags & 1 else 0) + (4 if flags & 2 else 0)
                if flags & 8:
                    default_duration = struct.unpack_from('>I', body, offset)[0]
            elif tag == b'tfdt':
                start = int.from_bytes(body[4:12] if body[0] else body[4:8], 'big')
            elif tag == b'trun':
                count = struct.unpack_from('>I', body, 4)[0]
                offset = 8 + (4 if flags & 1 else 0) + (4 if flags & 4 else 0)
                duration = 0
                for _ in range(count):
                    duration += struct.unpack_from('>I', body, offset)[0] if flags & 0x100 else default_duration
                    offset += sum(4 for bit in (0x100, 0x200, 0x400, 0x800) if flags & bit)
    if start is None or not duration:
        raise MediaError('Fragment has no reliable source timestamps.')
    return start/timescale, (start+duration)/timescale


class _MemoryRing:
    """Immutable GOP references pin exports while capture evicts old entries."""
    def __init__(self, seconds=300, max_bytes=512*1024**2):
        self.seconds, self.max_bytes = seconds, max_bytes
        self.init = b''
        self.rows = deque()
        self.bytes = 0
        self.lock = threading.Lock()

    def append(self, start, end, data):
        if len(data) > self.max_bytes:
            raise MediaError('Compressed GOP exceeds RAM ring budget.')
        with self.lock:
            self.rows.append((start, end, data))
            self.bytes += len(data)
            while self.rows and (self.bytes > self.max_bytes or self.rows[0][1] <= end-self.seconds):
                self.bytes -= len(self.rows.popleft()[2])

    def snapshot(self, start, end):
        with self.lock:
            rows = [row for row in self.rows if row[1] > start and row[0] < end]
            if not rows or rows[-1][1] < end-.001:
                return None
            if rows[0][0] > start+.001 or any(b[0]-a[1] > .001 for a,b in zip(rows, rows[1:])):
                raise MediaError('Requested interval was evicted or has a gap; refusing a truncated clip.')
            return self.init, rows

    def clear(self):
        with self.lock:
            self.rows.clear()
            self.init = b''
            self.bytes = 0

    def ingest(self, stream, stop):
        init = bytearray()
        moof = None
        while not stop():
            header = stream.read(8)
            if not header:
                break
            if len(header) != 8:
                raise MediaError('Incomplete compressed recording header.')
            size, kind = struct.unpack('>I4s', header)
            if not 8 <= size <= self.max_bytes:
                raise MediaError('Invalid or oversized compressed recording box.')
            body = stream.read(size-8)
            if len(body) != size-8:
                if stop():
                    break
                raise MediaError('Incomplete compressed recording fragment.')
            box = header+body
            if kind in (b'ftyp', b'moov'):
                init.extend(box)
                if len(init) > 1024**2:
                    raise MediaError('Oversized MP4 initialization data.')
                self.init = bytes(init)
            elif kind == b'moof':
                moof = box
            elif kind == b'mdat':
                if moof is None or not self.init:
                    raise MediaError('Recording fragment is missing initialization or GOP header.')
                start, end = _fragment_time(moof)
                self.append(start, end, moof+box)
                moof = None

class CameraSource:
    """One capture process, independent recording branch and latest-frame queue.

    Complete two-second GOPs live exclusively in bounded RAM. export_clean is
    the authorization boundary for writing an exact interval to private disk.
    Evicted or incomplete attempts fail closed, never producing truncated clips.
    """
    # Only the preview reader increments this per-source count, never device loss.
    dropped_outputs: int = 0

    def __init__(self, device, rotation, require4k, spool, native_size=None):
        if rotation not in (0, 90, 180, 270):
            raise MediaError('Rotation must be 0, 90, 180 or 270 degrees.')
        if str(device) not in {item['id'] for item in cameras()}:
            raise MediaError('Camera unavailable. Connect/unlock iPhone, enable Continuity Camera, then refresh cameras.')
        self.spool = Path(spool).expanduser().resolve() / f'capture-{uuid.uuid4().hex}'
        self._closed = False
        self._capture_finished = False
        self._export_lock = threading.Lock()
        self.error = None
        self._queue = queue.Queue(maxsize=2)
        self._logs = deque(maxlen=30)
        self._first = threading.Event()
        self._ready = threading.Event()
        self._eof = threading.Event()
        self.actual_width = self.actual_height = self.actual_fps = None
        self._input_verified = threading.Event()
        self._input_pts = []
        self._input_time_base = None
        self.fps = 30.0
        self.rolling_sec = 300.0
        self.min_free_bytes = 2*1024**3
        self._ring = _MemoryRing(self.rolling_sec)
        self.duration = None
        # Portrait is a native request when no explicit rotation is selected.
        native = (2160, 3840) if require4k and rotation in (0, 180) else ((3840, 2160) if require4k else (1920, 1080))
        if native_size is not None:
            if (not isinstance(native_size, (tuple, list)) or len(native_size) != 2
                    or any(type(n) is not int or n <= 0 for n in native_size)):
                raise MediaError('Native size must contain two positive integer dimensions.')
            native = tuple(native_size)
            if require4k and sorted(native) != [2160, 3840]:
                raise MediaError('Strict 4K requires native 3840x2160 or 2160x3840; select HD explicitly.')
        self._native = native
        self.width, self.height = native[::-1] if rotation in (90, 270) else native
        self.analysis_width, self.analysis_height = self.width, self.height
        self._selection = CameraJoin(str(device), self.analysis_width*self.analysis_height*3)
        transforms = {0: [], 90: ['transpose=1'], 180: ['hflip', 'vflip'], 270: ['transpose=2']}[rotation]
        base = ','.join(transforms) or 'null'
        graph = (f'[0:v]split=2[input][cadence];[cadence]'
                 f'showinfo@capture_pts=checksum=0,nullsink;[input]{base},'
                 'setpts=PTS-STARTPTS,split=2[clean][sample];[sample]fps=10[preview]')
        args = ['ffmpeg', '-hide_banner', '-nostdin', '-nostats', '-copyts', '-f', 'avfoundation', '-framerate', '30',
                '-video_size', f'{native[0]}x{native[1]}', '-i', f'{device}:none',
                '-filter_complex', graph, '-map', '[clean]', '-an', '-c:v', 'libx264',
                '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', '-bf', '0', '-r', '30', '-g', '60',
                '-force_key_frames', 'expr:gte(t,n_forced*2)', '-f', 'mp4',
                '-video_track_timescale', '30000', '-movflags', 'empty_moov+default_base_moof+frag_keyframe',
                '-flush_packets', '1', 'MEMORY_PIPE',
                '-map', '[preview]', '-an', '-stats_mux_pre', 'MAPPING_PIPE',
                '-stats_mux_pre_fmt', '{n} {ni}', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1']
        map_fd, map_out = os.pipe()
        self._mapping = os.fdopen(map_fd, 'rb')
        args[args.index('MAPPING_PIPE')] = f'pipe:{map_out}'
        read_fd, write_fd = os.pipe()
        self._compressed = os.fdopen(read_fd, 'rb')
        args[args.index('MEMORY_PIPE')] = f'pipe:{write_fd}'
        try:
            self._process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                             pass_fds=(write_fd, map_out))
        except OSError as exc:
            self._compressed.close()
            self._mapping.close()
            raise MediaError(f'Camera capture could not start: {exc}') from exc
        finally:
            os.close(write_fd)
            os.close(map_out)
        self._recorder = threading.Thread(target=self._record, daemon=True)
        self._recorder.start()
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._logger = threading.Thread(target=self._log, daemon=True)
        self._mapper = threading.Thread(target=self._read_mapping, daemon=True)
        self._mapper.start()
        self._logger.start()
        self._reader.start()
        deadline = time.monotonic()+20
        ready = self._ready.wait(20)
        verified = self._wait_input_verification(deadline) if ready else False
        if not ready or not verified or not self._first.is_set() or self.error:
            reason = self._capture_error()
            self.close()
            raise MediaError(reason)

    @property
    def capture_info(self):
        """Verified native INPUT metadata, before optional explicit rotation."""
        return dict(requested_width=self._native[0], requested_height=self._native[1],
                    requested_fps=30, actual_width=self.actual_width,
                    actual_height=self.actual_height, actual_fps=self.actual_fps,
                    fps_measurement_frames=len(self._input_pts),
                    first_frame_received=self._first.is_set(),
                    input_verified=self._input_verified.is_set(), eof=self._eof.is_set())

    def _capture_error(self):
        logs = '\n'.join(self._logs).lower()
        if any(word in logs for word in ('not authorized', 'permission', 'access denied', 'not permitted')):
            return 'Camera permission denied. Enable camera access for Orca/terminal in macOS Privacy & Security, then restart capture.'
        if any(word in logs for word in ('not supported', 'unsupported', 'supported modes', 'invalid video size')):
            w, h = self._native
            return (f'Camera does not support requested native {w}x{h} at 30 fps. '
                    'Select an explicit native HD mode, or connect a camera exposing 4K. No automatic fallback or upscale was used.')
        if self.error:
            return self.error
        if self._eof.is_set():
            return 'Camera ended before a verified first frame. Check the connection, unlock the iPhone and select a supported native mode.'
        if not self._first.is_set():
            return 'No camera frame received within 20 seconds. Check macOS camera permission, connection and whether another app is using the camera.'
        return 'Camera input metadata could not be verified. Capture was stopped; no unverified mode is accepted.'

    def _wait_input_verification(self, deadline):
        while time.monotonic() < deadline:
            if self._input_verified.wait(min(.05, max(0, deadline-time.monotonic()))):
                return True
            if self.error or self._eof.is_set():
                return False
        return False

    def _stop_for_clock_fault(self, detail):
        # Publish the diagnostic before the service acceptance fence.
        with self._analysis_write_lock():
            if getattr(self, '_clock_discontinuous', False):
                return
            self._clock_detail = self.error = self.error or detail
            self._clock_discontinuous = True
        self._process.terminate()

    def _measure_input_pts(self, text, original=None):
        if getattr(self, '_clock_discontinuous', False):
            return
        # FFmpeg progress updates can prefix a diagnostic in the same readline.
        text = text.rsplit('\r', 1)[-1]
        # Only this named branch observes original input PTS, before fps/setpts.
        if not re.match(r'\[showinfo@capture_pts(?:\s+@\s+[^\]]+)?\]', text):
            return
        if 'config in time_base:' in text:
            match = re.search(r'config in time_base:\s*(\d+)/(\d+)', text)
            if match and int(match[1]) > 0 and int(match[2]) > 0:
                time_base = Fraction(int(match[1]), int(match[2]))
                if self._input_time_base is not None and time_base != self._input_time_base:
                    self._stop_for_clock_fault('Camera input time base changed; capture stopped.')
                    return
                self._input_time_base = time_base
            return
        number = re.search(r'\bn:\s*(\d+)', text)
        if not number:
            return
        # pts_time uses limited significant digits; integer PTS preserves the
        # microsecond AVFoundation clock even with very large timestamp origins.
        match = re.search(r'\bpts:\s*(-?\d+)(?=\s|$)', text)
        try:
            if not match or self._input_time_base is None:
                raise ValueError
            pts = int(match[1])
            last_pts = getattr(self, '_last_input_pts', None)
            if last_pts is not None and pts <= last_pts:
                self._stop_for_clock_fault('Camera input timestamps are invalid or non-monotonic; capture stopped.')
                return
        except ValueError:
            detail = 'Camera input timestamps are invalid or non-monotonic; capture stopped.'
            if self._input_verified.is_set():
                self._stop_for_clock_fault(detail)
            else:
                self.error = detail
                self._process.terminate()
            return
        self._last_input_pts = pts
        if original is not None:
            original(int(number[1]), pts, self._input_time_base)
        if len(self._input_pts) >= 60:
            return
        self._input_pts.append(pts)
        if len(self._input_pts) != 60:
            return
        # Ignore first 15 frames: AVFoundation startup delivery can be jittery.
        # Use source media timestamps, never wall time, tbr, requested or output fps.
        origin = self._input_pts[15]
        stable = [(pts-origin)*float(self._input_time_base) for pts in self._input_pts[15:]]
        intervals = np.diff(stable)
        measured = (len(stable)-1)/(stable[-1]-stable[0])
        median_rate = 1/float(np.median(intervals))
        self.actual_fps = measured
        if not (29 <= measured <= 31 and 29 <= median_rate <= 31
                and float(intervals.max()) <= .15):
            self.error = f'Camera measured {measured:.2f} fps from input timestamps; stable native 30 fps input is required.'
            self._process.terminate()
        elif (self.actual_width, self.actual_height) == self._native and not self.error:
            self._input_verified.set()

    def _log(self):
        output_started = False
        try:
            for line in iter(self._process.stderr.readline, b''):
                text = line.decode(errors='replace').strip()
                self._logs.append(text)
                if self.error:
                    continue
                if not line.endswith(b'\n') and 'showinfo@capture_pts' in text:
                    raise ValueError('Incomplete camera input diagnostic at EOF.')
                self._measure_input_pts(text, self._selection.original)
                if text.startswith('Output #'):
                    output_started = True
                if not output_started and re.search(r'Stream #0:\d+.*Video:', text):
                    dimensions = re.search(r'\b(\d{2,5})x(\d{2,5})\b', text)
                    if dimensions:
                        actual = tuple(map(int, dimensions.groups()))
                        self.actual_width, self.actual_height = actual
                        if actual != self._native:
                            self.error = f'Camera returned {actual[0]}x{actual[1]}, not requested native {self._native[0]}x{self._native[1]}.'
                            self._process.terminate()
        except ValueError as exc:
            if not self._closed and not self._capture_finished:
                self._stop_for_clock_fault(str(exc))
        except OSError:
            # close() can close this descriptor while the logger is waiting.
            if not self._closed:
                self._stop_for_clock_fault('Camera diagnostic stream ended unexpectedly.')
        finally:
            self._selection.end_metadata('original')

    def _read_mapping(self):
        try:
            with self._mapping as pipe:
                for line in iter(lambda: pipe.readline(128), b''):
                    match = re.fullmatch(rb'(\d+) (\d+)\n', line)
                    if not match:
                        raise ValueError('Invalid camera mapping.')
                    self._selection.mapping(*map(int, match.groups()))
        except (OSError, ValueError) as exc:
            if not self._capture_finished and not self._closed:
                self._stop_for_clock_fault(str(exc))
        finally:
            self._selection.end_metadata('mapping')

    def _analysis_write_lock(self):
        return self.__dict__.setdefault('_queue_write_lock', threading.Lock())

    def _read(self):
        write_lock = self._analysis_write_lock()
        size = self.analysis_width*self.analysis_height*3
        index = 0
        try:
            while not self._closed:
                raw = self._process.stdout.read(size)
                if len(raw) != size:
                    if not self._closed and not self._capture_finished:
                        if raw:
                            raise ValueError('Partial camera BGR packet at EOF.')
                        self._selection.finish()
                        with write_lock:
                            if not self.error and self._first.is_set():
                                self.error = 'Camera stream ended after capture started. Check the cable/Continuity connection and restart capture.'
                    break
                if self._capture_finished or self.error:
                    continue
                matched = self._selection.pixels(index, raw)
                stamp = matched.stamp
                evidence = dict(output=matched.output_index, playback=matched.playback_t,
                                index=matched.source_index, pts=stamp.pts, timebase=stamp.timebase,
                                clock=stamp.source, origin=stamp.pts_origin, epoch=stamp.epoch,
                                originPts=self._selection.origin_pts)
                image = np.frombuffer(raw, np.uint8).reshape(self.analysis_height, self.analysis_width, 3)
                frame = evidence, image
                with write_lock:
                    if self._capture_finished:
                        continue  # Drain the pipe without admitting more analysis outputs.
                    try:
                        self._queue.put_nowait(frame)
                    except queue.Full:
                        try:
                            self._queue.get_nowait()
                            self.dropped_outputs += 1
                        except queue.Empty:
                            pass
                        self._queue.put_nowait(frame)
                self._first.set()
                self._ready.set()
                index += 1
        except (ValueError, OSError) as exc:
            if not self._closed and not self._capture_finished:
                self._stop_for_clock_fault(str(exc))
        finally:
            self._eof.set()
            self._ready.set()

    def frames(self, stop_event):
        deadline = time.monotonic() + 5
        while not stop_event.is_set() and not self._closed and not self._capture_finished:
            try:
                if getattr(self, '_clock_discontinuous', False):
                    raise MediaError(self.error)
                frame = self._queue.get(timeout=.2)
                if getattr(self, '_clock_discontinuous', False):
                    raise MediaError(self.error)
                yield frame
                deadline = time.monotonic() + 5  # Exclude time spent in inference.
            except queue.Empty:
                if self.error:
                    raise MediaError(self.error)
                if self._process.poll() is not None:
                    raise MediaError(self._capture_error())
                if not stop_event.is_set() and time.monotonic() >= deadline:
                    self._stop_for_clock_fault('Camera output timed out.')
                    raise MediaError(self.error)

    def _record(self):
        try:
            self._ring.ingest(self._compressed, lambda: self._closed)
        except (MediaError, OSError, ValueError) as exc:
            if not self._closed:
                with self._analysis_write_lock():
                    self.error = self.error or str(exc)
                if not getattr(self, '_clock_discontinuous', False):
                    self._process.terminate()

    def export_clean(self, start, end, dest):
        """Caller must authorize ownership before invoking this disk-write API.

        One exporter can pin up to one ring budget; refuse concurrent exports
        instead of allowing unbounded pinned memory. Callers should queue saves.
        """
        if not self._export_lock.acquire(blocking=False):
            raise MediaError('Another clean export is active; queue this save and retry.')
        try:
            self._export_clean(start, end, dest)
        finally:
            self._export_lock.release()

    def _export_clean(self, start, end, dest):
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end):
            raise MediaError('Clip interval must have finite 0 <= start < end.')
        deadline = time.monotonic()+12
        snapshot = None
        while time.monotonic() < deadline:
            snapshot = self._ring.snapshot(start, end)
            if snapshot is not None:
                break
            if self._closed or self.error or self._process.poll() is not None:
                break
            time.sleep(.05)
        if snapshot is None:
            raise MediaError('Clean recording has not finalized this interval; export refused.')
        init, rows = snapshot
        # GOP neighbours are never written to disk, including temporary files.
        # The decoder receives pinned immutable RAM fragments through stdin;
        # only the precisely trimmed, authorized output can reach the filesystem.
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(dest.parent).free < self.min_free_bytes:
            raise MediaError('Export requires at least 2 GiB free disk space.')
        temporary = dest.with_name(f'.{dest.stem}-{uuid.uuid4().hex}.mp4')
        relative = start-rows[0][0]
        process = None
        writer = None
        failed = []
        try:
            process = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-i', 'pipe:0',
                '-ss', str(relative), '-t', str(end-start), '-map', '0:v:0', '-an',
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
                '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(temporary)],
                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            pipe = process.stdin
            def feed():
                try:
                    pipe.write(init)
                    for _, _, data in rows:
                        pipe.write(data)
                except (OSError, ValueError) as exc:
                    failed.append(str(exc))
                finally:
                    pipe.close()
            writer = threading.Thread(target=feed, daemon=True)
            writer.start()
            # communicate owns stderr, while feed exclusively owns stdin.
            process.stdin = None
            _, errors = process.communicate(timeout=120)
            writer.join(timeout=2)
            if process.returncode or failed:
                raise MediaError('Authorized clip export failed: '+errors.decode(errors='replace')[-3000:])
            if probe(temporary)['duration'] <= 0:
                raise MediaError('Export produced an empty clip.')
            temporary.replace(dest)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise MediaError(f'Authorized clip export failed: {exc}') from exc
        finally:
            _terminate(process)
            if writer:
                writer.join(timeout=2)
            temporary.unlink(missing_ok=True)

    def finish_capture(self):
        """Flush capture, retaining the RAM ring for queued authorized exports.

        Call close() only after pending saves finish. No camera is restarted and
        no media reaches disk. Normal FFmpeg termination flushes the final GOP.
        """
        if self._capture_finished:
            return
        self._capture_finished = True
        try:
            if self._process.poll() is None:
                self._process.send_signal(signal.SIGINT)
                try:
                    self._process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    self.error = 'Camera did not finalize within 8 seconds; incomplete intervals are unavailable.'
                    self._process.kill()
                    self._process.wait(timeout=3)
        finally:
            try:
                # Readers must drain both pipes before their descriptors are closed.
                self._reader.join(timeout=3)
                self._logger.join(timeout=3)
                self._mapper.join(timeout=3)
                self._recorder.join(timeout=3)
                _terminate(self._process)
                self._compressed.close()
            finally:
                # Finish any in-flight eviction before the service snapshots the count.
                with self._analysis_write_lock(), self._queue.mutex:
                    self._queue.queue.clear()

    def close(self):
        self.finish_capture()
        self._closed = True
        self._ring.clear()


def open_file(path):
    return FileSource(path)


def open_camera(device, rotation=0, require4k=True, spool=Path.home()/'Movies'/'ChalkCut'/'spool', native_size=None):
    return CameraSource(device, rotation, require4k, spool, native_size)


class OverlayWriter:
    def __init__(self, path, fps=10):
        if not math.isfinite(fps) or fps <= 0:
            raise MediaError('Overlay fps must be positive and finite.')
        self.path = Path(path)
        self.fps = fps
        self._process = None
        self._shape = None
        self._closed = False
        self._temporary = self.path.with_name(f'.{self.path.stem}-{uuid.uuid4().hex}.mp4')
        self._stderr = None

    def write(self, frame_bgr):
        if self._closed:
            raise MediaError('Overlay writer is closed.')
        if frame_bgr.dtype != np.uint8 or frame_bgr.ndim != 3 or frame_bgr.shape[2] != 3:
            raise MediaError('Overlay frame must be uint8 BGR HxWx3.')
        if self._process is None:
            self._shape = frame_bgr.shape
            h, w = self._shape[:2]
            self.path.parent.mkdir(parents=True, exist_ok=True)
            # File-backed stderr avoids pipe deadlocks for a long recording.
            import tempfile
            self._stderr = tempfile.TemporaryFile()
            self._process = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo',
                '-pix_fmt', 'bgr24', '-s', f'{w}x{h}', '-r', str(self.fps), '-i', 'pipe:0',
                '-an', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast',
                '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(self._temporary)],
                stdin=subprocess.PIPE, stderr=self._stderr)
        if frame_bgr.shape != self._shape:
            raise MediaError('Overlay dimensions changed during recording.')
        try:
            self._process.stdin.write(np.ascontiguousarray(frame_bgr).tobytes())
        except BrokenPipeError as exc:
            raise MediaError('Overlay encoder stopped.') from exc

    def close(self):
        if self._closed:
            return
        self._closed = True
        if self._process:
            self._process.stdin.close()
            try:
                status = self._process.wait(timeout=60)
                self._stderr.seek(0)
                error = self._stderr.read().decode(errors='replace')
                if status:
                    raise MediaError('Overlay export failed: '+error[-2000:])
                self._temporary.replace(self.path)
            finally:
                if self._process.poll() is None:
                    self._process.kill()
                    self._process.wait()
                self._stderr.close()
                self._temporary.unlink(missing_ok=True)
