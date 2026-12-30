"""Single-input FFmpeg reader with synchronous or bounded queued delivery."""
from contextlib import closing, contextmanager, ExitStack, nullcontext
import os
import re
import selectors
from socket import socketpair
from time import monotonic

from ._original_rows import OriginalRows
from ._mov_child import open_mov_child
from ._live_queue import LiveQueue
from .live_join import LiveJoin
from .mov_timing_owner import open_mov_timing

_PIXEL_BUDGET = 64 << 20


def _frames(job, streams, join, size, original, timing, timeout, guard, wake=None):
    pixels, _, maps = streams
    packet = matched = 0
    deadline = monotonic() + timeout
    with selectors.DefaultSelector() as sel:
        for pipe in streams:
            sel.register(pipe, selectors.EVENT_READ, bytearray())
        if wake is not None:
            sel.register(wake, selectors.EVENT_READ)
        while len(sel.get_map()) > int(wake is not None):
            left = deadline - monotonic()
            if left <= 0 or not (events := sel.select(left)):
                raise TimeoutError('no verified live output before deadline')
            for key, _ in events:
                if key.fileobj is wake:
                    return
                buf, pipe = key.data, key.fileobj
                chunk = os.read(key.fd, 65536)
                if not chunk:
                    if buf:
                        raise ValueError('partial FFmpeg packet or line at EOF')
                    sel.unregister(pipe)
                    continue
                buf.extend(chunk)
                while buf:
                    if pipe is pixels:
                        if len(buf) < size:
                            break
                        if (packet - matched + 1) * size > _PIXEL_BUDGET:
                            raise ValueError('unmatched pixel byte limit exceeded')
                        ready = join.pixels(packet, bytes(buf[:size]))
                        del buf[:size]
                        packet += 1
                    else:
                        end = buf.find(b'\n')
                        if (len(buf) if end < 0 else end) > 8192:
                            raise ValueError('FFmpeg metadata line limit exceeded')
                        if end < 0:
                            break
                        line = buf[:end]
                        del buf[:end+1]
                        if pipe is maps:
                            if not re.fullmatch(rb'\d+ \d+', line):
                                raise ValueError('invalid FFmpeg mapping')
                            ready = join.mapping(*map(int, line.split()))
                        else:
                            ready = original.feed(line, join, guard)
                    for frame in ready:
                        matched = frame.output_index + 1
                        if original.startup_ready and frame.source_index >= 59:
                            yield frame
                            deadline = monotonic() + timeout  # Exclude time held by the consumer.
        result = job.wait(max(0, deadline - monotonic()))
        if result is None:
            raise TimeoutError('decoder still running after pipe EOF')
        state, status, reason = result
        if state != 'reaped' or reason is not None:
            raise ValueError('decoder did not finish naturally')
        if status:
            raise ValueError(f'FFmpeg failed ({os.waitstatus_to_exitcode(status)})')
        with guard:
            join.finish()
        if not original.startup_ready or not packet:
            raise ValueError('incomplete startup or no output')
        timing.finish()


@contextmanager
def _reader(path, owner, executable, native, rotation, timeout, guard, wake=None):
    """Stable MOV, fixed server stdio and trusted absolute decoder. Media time, not exposure or UTC."""
    if not 0 < timeout <= 60 or len(native) != 2 or any(type(v) is not int or v < 1 for v in native):
        raise ValueError('invalid live reader limits')
    transform = {0: 'null', 90: 'transpose=1', 180: 'hflip,vflip', 270: 'transpose=2'}[rotation]
    size = native[::-1] if rotation in (90, 270) else native
    count = size[0] * size[1] * 3
    if count > _PIXEL_BUDGET:
        raise ValueError('frame exceeds pixel byte limit')
    join = LiveJoin("mov", frame_bytes=count, limit=128)
    with open_mov_timing(path) as timing:
        def options(writer):
            return ['-nostdin', '-hide_banner', '-nostats', '-xerror', '-copyts',
                    '-loglevel', 'repeat+info', '-noautorotate', *timing.inputs, '-map', '0:v:0', '-vf',
                    f'showinfo@original=checksum=0,{transform},setpts=PTS-STARTPTS,fps=10',
                    '-stats_mux_pre', f'/dev/fd/{writer}', '-stats_mux_pre_fmt', '{n} {ni}',
                    '-threads:v', '1', '-fps_mode', 'passthrough', '-pix_fmt', 'bgr24',
                    '-f', 'rawvideo', 'pipe:1']
        source, = timing.pass_fds
        with open_mov_child(owner, executable, source, options) as (job, streams):
            original = OriginalRows(native, timing.verify)
            with closing(_frames(job, streams, join, count, original, timing, timeout, guard, wake)) as frames:
                yield size, frames, job, join


@contextmanager
def open_live(path, *, owner, executable, native, rotation, timeout=5.0):
    with _reader(path, owner, executable, native, rotation, timeout, nullcontext()) as (size, frames, _, _):
        yield size, frames


@contextmanager
def open_queued_live(path, *, owner, executable, native, rotation, timeout=5.0):
    """Read ahead on the same verified reader; the caller owns the context throughout preview."""
    queue = LiveQueue()
    with ExitStack() as stack:
        wake, signal = socketpair()
        stack.enter_context(wake)
        stack.enter_context(signal)
        size, frames, job, join = stack.enter_context(_reader(
            path, owner, executable, native, rotation, timeout, queue.guard, wake))

        def cancel():
            signal.sendall(b"x")
            owner.stop(job, "reader stopped")

        with queue.running(frames, stack, cancel, join):
            yield size, queue
