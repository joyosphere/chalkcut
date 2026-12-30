"""Local operator media, independent source clocks and atomic publication."""
from __future__ import annotations

import contextlib
import fcntl
import json
import os
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

import cv2
import numpy as np

WEEK = 7 * 24 * 3600
NAMES = {'clean': 'clean.mp4', 'overlay': 'overlay.mp4', 'poster': 'poster.jpg', 'trace': 'trace.json'}
SAFE_ID = re.compile(r'[0-9a-f]{32}')
TB = Fraction(1, 1000)


def encode_preview(frame):
    h, w = frame.shape[:2]
    scale = min(1, 1280 / max(h, w))
    wh = (max(2, int(w * scale) // 2 * 2), max(2, int(h * scale) // 2 * 2))
    if wh != (w, h):
        frame = cv2.resize(frame, wh, interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, 81])
    if not ok:
        raise RuntimeError('Could not encode the analysis frame.')
    return frame, buf.tobytes()


class DiagnosticVideo:
    """Encode the measured frames using their original timestamps, never the UI clock."""
    def __init__(self, path):
        self.path = path
        self.out = self.stream = None
        self.previous = -1

    def write(self, frame, t):
        import av
        tick = max(0, round(float(t) * 1000))
        if tick <= self.previous:
            return
        if self.out is None:
            self.out = av.open(str(self.path), 'w', options={'movflags': '+faststart'})
            self.stream = self.out.add_stream('libx264', rate=10)
            self.stream.width, self.stream.height = frame.shape[1], frame.shape[0]
            self.stream.pix_fmt = 'yuv420p'
            self.stream.time_base = self.stream.codec_context.time_base = TB
            self.stream.codec_context.thread_count = 2
            self.stream.codec_context.max_b_frames = 0
            self.stream.options = {'preset': 'ultrafast', 'crf': '21'}
        packet = av.VideoFrame.from_ndarray(frame, format='bgr24')
        packet.pts, packet.time_base = tick, TB
        for out in self.stream.encode(packet):
            self.out.mux(out)
        self.previous = tick

    def close(self):
        if self.out is not None:
            try:
                for packet in self.stream.encode(None):
                    self.out.mux(packet)
            finally:
                self.out.close()
                self.out = None


@dataclass(frozen=True)
class Sample:
    t: float
    row: dict
    jpg: bytes


class Window:
    """Bound live memory. Refuse an incomplete export rather than making a partial clip."""
    def __init__(self, seconds=240, max_bytes=96 * 1024**2):
        self.q, self.size = deque(), 0
        self.seconds, self.max_bytes = seconds, max_bytes

    def append(self, sample):
        self.q.append(sample)
        self.size += len(sample.jpg)
        while self.q and (sample.t - self.q[0].t > self.seconds or self.size > self.max_bytes):
            self.size -= len(self.q.popleft().jpg)

    def slice(self, start, end):
        if not self.q or self.q[0].t > start + .23 or self.q[-1].t < end - .23:
            return []
        result = [s for s in self.q if start - .0001 <= s.t <= end + .0001]
        if (not result or result[0].t > start + .25 or result[-1].t < end - .25
                or any(b.t - a.t > 1.5 for a, b in zip(result, result[1:]))):
            return []
        return result


def compact(row):
    # Coordinates are drawn into operator video, not exposed in the catalog or persisted twice.
    return {k: v for k, v in row.items() if k not in {'keypoints', 'box', 'mat_line'}}


def trace_row(row, start):
    item = compact(row)
    item['source_t'] = float(row['t'])
    item['t'] = round(max(0., item['source_t'] - start), 5)
    return item


def marker_for(samples, takeoff, end, allowed):
    """Do not transfer ownership between subjects, use preroll, or elect a conflicting ID."""
    hits = {}
    for s in samples:
        if s.t < takeoff or s.t > end:
            continue
        r = s.row
        if r.get('ambiguous') or r.get('track_conflict') or r.get('marker_conflict'):
            return None
        tag = r.get('marker')
        if type(tag) is int and r.get('person'):
            hits.setdefault(tag, []).append(s.t)
    if len(hits) != 1:
        return None
    tag, times = next(iter(hits.items()))
    # Engine associates repeated torso observations. Require at least one consecutive run
    # at source-time scale as independent protection at the file publication boundary.
    first = prev = None
    count = 0
    for t in times:
        if prev is None or t - prev > .35:
            first, count = t, 0
        count += 1
        if count >= 3 and t - first >= .25 - 1e-6 and tag in allowed:
            return tag
        prev = t
    return None


def _prepare_record(fd, cid, *, name, source, start, end, ownership, marker, kind, rows, cuts=None):
    rec = dict(id=cid, name=name, source=source, kind=kind, start=round(start, 4),
               end=round(end, 4), duration=round(end-start, 4), created=time.time(),
               ownership=ownership, markerId=marker)
    def write_json(name, value, **kwargs):
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        with os.fdopen(os.open(name, flags, 0o600, dir_fd=fd), 'w') as stream:
            json.dump(value, stream, allow_nan=False, **kwargs)

    write_json(NAMES['trace'], {'start':start, 'end':end, 'rows':rows,
        'cuts':cuts or [], 'clock':'source-seconds'}, separators=(',', ':'))
    for k, fname in NAMES.items():
        try:
            present = stat.S_ISREG(os.stat(fname, dir_fd=fd, follow_symlinks=False).st_mode)
        except FileNotFoundError:
            present = False
        rec[k] = f'/media/{cid}/{fname}' if present else None
    if not all(rec[k] for k in ('trace','poster','overlay')) or (kind=='clip' and not rec['clean']):
        raise RuntimeError('Incomplete export; the filmstrip was not updated.')
    write_json('clip.json', rec)
    return rec


DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


@contextlib.contextmanager
def _directory(parent_fd, name):
    fd = os.open(name, DIR_FLAGS, dir_fd=parent_fd)
    try:
        yield fd
    finally:
        os.close(fd)


def _read_json(parent_fd, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent_fd)
    with os.fdopen(fd) as stream:
        return json.load(stream)


def _withdraw_moved(parent_fd, moved, clips_fd, remove_clip):
    def restore(dest):
        os.replace(dest, dest, src_dir_fd=clips_fd, dst_dir_fd=parent_fd)

    # A failed delete can leave an empty directory. Retry only failures, including those
    # directories, without interrupting their siblings or waiting forever on a bad disk.
    for action in (restore, remove_clip, restore):
        failures = {}
        for dest in moved:
            try:
                action(dest)
            except OSError as exc:
                failures[dest] = exc
        if not failures:
            return
        moved = list(failures)
    raise next(iter(failures.values()))


def _require_volume_ownership(root):
    # BSD stat resolves the selected directory's device, including APFS firmlinks.
    error = 'Reopen requires verified volume ownership. Reconnect or select an owner-enforcing volume.'
    try:
        device = subprocess.check_output(['/usr/bin/stat', '-f', '%Sd', root], timeout=5).strip()
        if not re.fullmatch(rb'disk[0-9]+(?:s[0-9]+)*', device):
            raise ValueError(error)
        disk = device.decode('ascii')
        raw = subprocess.check_output(['/usr/sbin/diskutil', 'info', '-plist', disk], timeout=5)
        info = plistlib.loads(raw)
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException) as exc:
        raise ValueError(error) from exc
    if (not isinstance(info, dict) or info.get('DeviceIdentifier') != disk
            or info.get('GlobalPermissionsEnabled') is not True):
        raise ValueError(error)


class Library:
    def __init__(self, root, *, existing=False):
        self.root = Path(root).expanduser().absolute()
        owner = self.root / '.owner.lock'
        self.clips = self.root / 'clips'
        self.scratch = self.root / '.work'
        self.pending = self.root / '.pending'
        if existing:
            dirs = (self.root, self.clips, self.scratch, self.pending)
            try:
                validated = tuple(d.lstat() for d in dirs)
                owner_stat = owner.lstat()
            except FileNotFoundError as exc:
                raise ValueError('Select an existing Field Console library or reconnect its disk.') from exc
            if not all(stat.S_ISDIR(d.st_mode) for d in validated) or not stat.S_ISREG(owner_stat.st_mode):
                raise ValueError('Select an existing Field Console library or reconnect its disk.')
            root_stat = validated[0]
            if root_stat.st_uid != os.geteuid() or root_stat.st_mode & 0o077:
                raise ValueError('Reopen requires an owner-only library directory belonging to the current user.')
            if sys.platform == 'darwin':
                _require_volume_ownership(self.root)
                # With -e each macOS ACL entry occupies an extra line, even on mode 0700.
                acl = subprocess.run(['/bin/ls', '-ldbe', self.root], capture_output=True)
                if acl.returncode or len(acl.stdout.splitlines()) != 1:
                    raise ValueError('Reopen requires a verifiable owner-only directory without an extended ACL.')
            self.lockfile = owner.open('rb')
        else:
            self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.root.chmod(0o700)
            self.lockfile = owner.open('a')
        try:
            fcntl.flock(self.lockfile.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.lockfile.close()
            raise RuntimeError('Another Field Console is using this library.')
        self._lock = threading.RLock()
        self._import_fds = {}
        self._root_fd = self._clips_fd = self._scratch_fd = self._pending_fd = None
        try:
            self._root_fd = os.open(self.root, DIR_FLAGS)
            if not os.path.samestat(os.fstat(self.lockfile.fileno()),
                                    os.stat(owner.name, dir_fd=self._root_fd, follow_symlinks=False)):
                raise RuntimeError('The selected library directory has changed.')
            if not existing:
                for d in (self.clips, self.scratch, self.pending):
                    try:
                        os.mkdir(d.name, mode=0o700, dir_fd=self._root_fd)
                    except FileExistsError:
                        pass
            # Unlink relative to this directory even if the selected path is replaced mid-prune.
            self._clips_fd = os.open('clips', DIR_FLAGS, dir_fd=self._root_fd)
            self._scratch_fd = os.open('.work', DIR_FLAGS, dir_fd=self._root_fd)
            self._pending_fd = os.open('.pending', DIR_FLAGS, dir_fd=self._root_fd)
            if existing:
                opened = (self._root_fd, self._clips_fd, self._scratch_fd, self._pending_fd, self.lockfile.fileno())
                if not all(os.path.samestat(before, os.fstat(fd))
                           for before, fd in zip((*validated, owner_stat), opened)):
                    raise RuntimeError('The selected library directory has changed.')
            self._load()
        except BaseException:
            self.close()
            raise

    def _load(self):
        self._reserved = set()
        self._expired = set()
        # Never build an index over an incomplete publication. If storage is still
        # inaccessible, leave its receipt intact and release the owner lock for a later open.
        self._recover_pending()
        # Only remove our generated transient children, and only with the exclusive lock.
        for name in os.listdir(self._scratch_fd):
            if SAFE_ID.fullmatch(name) and stat.S_ISDIR(os.stat(
                    name, dir_fd=self._scratch_fd, follow_symlinks=False).st_mode):
                self._check_selected_root()
                self._remove_tree(self._scratch_fd, name)
        self.entries = {}
        for name in os.listdir(self._clips_fd):
            if not SAFE_ID.fullmatch(name):
                continue
            try:
                with _directory(self._clips_fd, name) as clip:
                    rec = _read_json(clip, 'clip.json')
                if rec['id'] == name:
                    self.entries[name] = rec
            except (OSError, ValueError, KeyError):
                continue
        self.prune()

    def _recover_pending(self):
        for receipt in os.listdir(self._pending_fd):
            self._check_selected_root()
            if not SAFE_ID.fullmatch(receipt) or not stat.S_ISREG(os.stat(
                    receipt, dir_fd=self._pending_fd, follow_symlinks=False).st_mode):
                raise ValueError('Invalid pending publication receipt.')
            ids = _read_json(self._pending_fd, receipt)
            if not isinstance(ids, list) or not all(isinstance(cid, str) and SAFE_ID.fullmatch(cid) for cid in ids):
                raise ValueError('Invalid pending publication IDs.')
            trash = self.staging()
            with _directory(self._scratch_fd, trash.name) as target:
                for cid in ids:
                    self._check_selected_root()
                    try:
                        os.rename(cid, cid, src_dir_fd=self._clips_fd, dst_dir_fd=target)
                    except FileNotFoundError:
                        pass  # Never moved, or already withdrawn.
            self._check_selected_root()
            os.unlink(receipt, dir_fd=self._pending_fd)

    def _check_selected_root(self):
        if self._root_fd is None:
            return  # A final snapshot may be read after close.
        if (not os.path.samestat(os.fstat(self._root_fd), self.root.lstat())
                or not os.path.samestat(os.fstat(self._clips_fd), self.clips.lstat())
                or not os.path.samestat(os.fstat(self._scratch_fd), self.scratch.lstat())
                or not os.path.samestat(os.fstat(self._pending_fd), self.pending.lstat())):
            raise RuntimeError('The selected library directory has changed. Stop the console before reopening.')

    def _work_parent(self, parent):
        if self._scratch_fd is None:
            raise RuntimeError('The selected library is closed.')
        if parent == self.scratch:
            return contextlib.nullcontext(self._scratch_fd)
        if parent.parent != self.scratch or not SAFE_ID.fullmatch(parent.name):
            raise ValueError('Invalid publication staging directory.')
        return _directory(self._scratch_fd, parent.name)

    def staging(self, parent=None, *, import_cleanup=False):
        with self._lock:
            self._check_selected_root()
            parent = self.scratch if parent is None else parent
            with self._work_parent(parent) as fd:
                name = uuid.uuid4().hex
                os.mkdir(name, mode=0o700, dir_fd=fd)
                stage = parent / name
                if import_cleanup:
                    self._import_fds[stage] = os.open(name, DIR_FLAGS, dir_fd=fd)
                return stage

    def discard_import_stage(self, stage):
        with self._lock:
            fd = self._import_fds.pop(stage, None)
            if fd is None:
                return
            try:
                self._check_selected_root()
                original = os.fstat(fd)
                def still_owned():
                    return os.path.samestat(original, os.stat(
                        stage.name, dir_fd=self._scratch_fd, follow_symlinks=False))
                if still_owned():
                    self._empty_tree(fd, '.')
                    if still_owned():
                        os.rmdir(stage.name, dir_fd=self._scratch_fd)
            except (OSError, RuntimeError):
                pass  # Leave unconfirmed stages for normal recovery at reopen.
            finally:
                os.close(fd)

    def prepare_record(self, d, **metadata):
        with self._lock:
            self._check_selected_root()
            if not SAFE_ID.fullmatch(d.name):
                raise ValueError('Invalid staging ID.')
            with self._work_parent(d.parent) as work, _directory(work, d.name) as stage:
                return _prepare_record(stage, d.name, **metadata)

    def commit(self, d, **metadata):
        rec = self.prepare_record(d, **metadata)
        self.publish(d.parent, [rec])
        return rec

    def publish(self, parent, records):
        """Readers see one index update; undo only this batch's successful moves on failure."""
        with self._lock:
            self._check_selected_root()
            if self._clips_fd is None:
                raise RuntimeError('The selected library is closed.')
            entries = self.entries.copy()
            ids = []
            for rec in records:
                cid = rec['id']
                if not SAFE_ID.fullmatch(cid):
                    raise ValueError('Invalid publication ID.')
                dest = self.clips / cid
                if cid in entries or cid in self._reserved or cid in self._expired:
                    raise FileExistsError(dest)
                try:
                    os.stat(cid, dir_fd=self._clips_fd, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    raise FileExistsError(dest)
                ids.append(cid)
                entries[cid] = rec
            if not ids:
                return

            # Activate a complete receipt before the first move, outside the job's
            # scratch tree. Removing it is the batch commit, including on a clean reopen.
            receipt = ids[0]
            with self._work_parent(parent) as work:
                with _directory(work, receipt) as first:
                    fd = os.open('.publish', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=first)
                    with os.fdopen(fd, 'w') as stream:
                        json.dump(ids, stream)
                    os.replace('.publish', receipt, src_dir_fd=first, dst_dir_fd=self._pending_fd)
                moved = []
                try:
                    for cid in ids:
                        os.replace(cid, cid, src_dir_fd=work, dst_dir_fd=self._clips_fd)
                        moved.append(cid)
                    os.unlink(receipt, dir_fd=self._pending_fd)
                except Exception:
                    try:
                        _withdraw_moved(work, moved, self._clips_fd, self._remove_clip)
                        os.unlink(receipt, dir_fd=self._pending_fd)
                    except Exception:
                        self._reserved.update(ids)
                        raise
                    raise
            self.entries = entries

    def _remove_clip(self, cid):
        self._remove_tree(self._clips_fd, cid)

    @staticmethod
    def _remove_tree(parent_fd, cid):
        Library._empty_tree(parent_fd, cid)
        os.rmdir(cid, dir_fd=parent_fd)

    @staticmethod
    def _empty_tree(parent_fd, cid):
        # fwalk keeps traversal FD-relative and never follows directory symlinks, also on 3.10.
        for _, dirs, files, fd in os.fwalk(cid, topdown=False, dir_fd=parent_fd):
            for name in files:
                os.unlink(name, dir_fd=fd)
            for name in dirs:
                try:
                    os.rmdir(name, dir_fd=fd)
                except NotADirectoryError:
                    os.unlink(name, dir_fd=fd)

    def prune(self):
        now = time.time()
        with self._lock:
            self._check_selected_root()
            for cid, rec in list(self.entries.items()):
                if now - rec['created'] >= WEEK:
                    del self.entries[cid]
                    self._expired.add(cid)
            if self._clips_fd is None:
                return  # Do not interpret an ID relative to the process working directory.
            for cid in self._expired.copy():
                try:
                    self._remove_clip(cid)
                except OSError:
                    pass  # A partial deletion must not expose the entry or interrupt siblings.
                try:
                    os.stat(cid, dir_fd=self._clips_fd, follow_symlinks=False)
                except FileNotFoundError:
                    self._expired.remove(cid)
                except OSError:
                    pass  # Absence is not confirmed; retry on the next prune.

    def catalog(self):
        self.prune()
        with self._lock:
            return sorted(self.entries.values(), key=lambda r: r['created'], reverse=True)

    def asset(self, cid, name):
        with self._lock:
            self._check_selected_root()
            rec = self.entries.get(cid)
            if (not rec or time.time() - rec['created'] >= WEEK
                    or name not in NAMES.values() or not rec[next(k for k,v in NAMES.items() if v==name)]):
                return None
        return self.clips / cid / name

    def close(self):
        with self._lock:
            for fd in self._import_fds.values():
                os.close(fd)
            self._import_fds.clear()
            for attr in ('_pending_fd', '_scratch_fd', '_clips_fd', '_root_fd'):
                fd = getattr(self, attr)
                if fd is not None:
                    os.close(fd)
                    setattr(self, attr, None)
            self.lockfile.close()


def prepare_pair(lib, d, source, samples, cut, name, origin, tag, *, capture_duration_us=None):
    if origin == 'live' and type(tag) is not int:
        raise ValueError('A registered sticker is required to save a live clip.')
    start, end = float(cut['start']), float(cut['end'])
    if origin == 'import':
        qualifies = capture_duration_us is not None and capture_duration_us >= 3_000_000
    else:
        qualifies = end - float(cut['takeoff']) >= 3 - 1e-6
    if not samples or not qualifies:
        raise ValueError('Not a qualifying complete window.')
    source.export_clean(start, end, d / NAMES['clean'])
    writer = DiagnosticVideo(d / NAMES['overlay'])
    try:
        for i, s in enumerate(samples):
            frame = cv2.imdecode(np.frombuffer(s.jpg, np.uint8), cv2.IMREAD_COLOR)
            writer.write(frame, 0. if i == 0 else s.t-start)
    finally:
        writer.close()
    # Corresponds to five seconds into the climb or the last available frame of a short climb.
    best = min(samples, key=lambda s: abs(s.t - min(cut['takeoff']+5, end)))
    (d / NAMES['poster']).write_bytes(best.jpg)
    return lib.prepare_record(d, name=name, source=origin, kind='clip', start=start, end=end,
                          ownership='registered-tag' if origin=='live' else 'operator-only',
                          marker=tag, rows=[trace_row(s.row, start) for s in samples], cuts=[cut])


def export_pair(lib, source, samples, cut, name, origin, tag):
    d = lib.staging()
    try:
        rec = prepare_pair(lib, d, source, samples, cut, name, origin, tag)
        lib.publish(d.parent, [rec])
        return rec
    finally:
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
