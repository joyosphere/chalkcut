"""Two independent analysis paths; selecting a clip never touches the live path."""
from __future__ import annotations

import copy
import os
import queue
import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from fractions import Fraction
from pathlib import Path

from . import media
from .input_release import select_input
from .library import (DiagnosticVideo, NAMES, Sample, Window, compact, encode_preview,
                      export_pair, marker_for, prepare_pair, trace_row)

FILE_TYPES = {'.mov', '.mp4', '.m4v', '.mkv', '.webm', '.avi'}
MAX_IMPORTS = 3
IMPORT_CLOSED = 'Import not accepted: the analyzer is shutting down.'
RESERVE = 2 * 1024 ** 3


def _member_owns_attempt(session, cut, tag):
    # No authenticated mapping producer exists. A visual tag match is not ownership.
    return False


def confirmed_cut(row):
    # Keep physical footage cut at contact, but retain the later evidence that confirmed it.
    return {**row['cut'], 'confirmedAt': float(row['t']),
            'landingEvidence': dict(row.get('evidence') or {})}


def file_review_row(raw, observed):
    """Only timestamp fields change domains; evidence durations stay in capture seconds."""
    row = compact(raw)
    evidence = dict(row.get('evidence') or {})
    for key in ('start', 'landing_first'):
        if evidence.get(key) is not None:
            evidence[key] = observed[evidence[key]][0]
    row['evidence'] = evidence
    if not (cut := row.get('cut')):
        return row, None

    takeoff, takeoff_us = observed[cut['takeoff']]
    end, end_us = observed[cut['end']]
    row['cut'] = dict(start=max(0., round(takeoff - 1., 6)), takeoff=takeoff, end=end)
    return row, end_us - takeoff_us


def file_samples(source, engine, stop, max_gap):
    """Analyze distinct capture instants; keep every playback frame for review."""
    observed = {}  # Engine seconds -> (first corresponding playback time, exact capture µs).
    first_us = last_us = last_index = None
    gap_us = round(max_gap * 1_000_000)
    for frame in source.stamped_frames(stop, max_gap_us=gap_us, require_continuous=True):
        if stop.is_set():
            break
        t, stamp = frame.playback_t, frame.stamp
        us = stamp.capture_us
        if stamp.epoch != 0 or us is None or stamp.reason is not None:
            raise ValueError('Discontinuous file capture clock.')
        if us == last_us:
            if frame.source_index != last_index:
                # Different pixels at the same instant have no independent pose evidence.
                reduced, jpg = encode_preview(frame.bgr)
                row = {'state': 'UNKNOWN'}
            row = {'state': row.get('state'), 'repeated': True}
            duration_us = None
        else:
            if first_us is None:
                first_us = us
            # Subtract capture instants exactly, including at the inclusive gap limit.
            capture = Fraction(us - first_us, 1_000_000)
            observed[capture] = (t, us)
            overlay, raw = engine.step(frame.bgr, capture)
            reduced, jpg = encode_preview(overlay)
            row, duration_us = file_review_row(raw, observed)
        last_us, last_index = us, frame.source_index
        yield Sample(t, {**row, 't': t}, jpg), reduced, duration_us


class ShutdownRequest:
    """Polled by the server and file reader; a signal handler only assigns a flag."""
    def __init__(self):
        self.requested = False

    def set(self):
        self.requested = True

    def is_set(self):
        return self.requested


class Studio:
    def __init__(self, library, *, engine_factory=None, file_factory=media.open_file, camera_factory=media.open_camera,
                 admit_input=None):
        if admit_input is not None:
            if not callable(admit_input):
                raise TypeError('admit_input must be callable')
            if engine_factory is not None or 'CHALKCUT_INPUT_RELEASE' in os.environ:
                raise ValueError('admit_input conflicts with engine_factory or CHALKCUT_INPUT_RELEASE')
        self._admit_input = admit_input
        self._reserved_inputs = {}  # Upload ownership only; never included in status.
        self.lib = library
        self._engine_factory, self._file, self._camera = engine_factory, file_factory, camera_factory
        self._lock = threading.RLock()
        self.shutdown_request = ShutdownRequest()
        self._stop = threading.Event()
        self._inbox = queue.Queue()
        self._uploads = {}  # Private stages not yet handed to the importer.
        self._jobs = {}
        self._camera_source = None
        self._preview_reader = None
        self._live_thread = None
        self._export = ThreadPoolExecutor(max_workers=1, thread_name_prefix='field-save')
        self.jpeg = None
        self.live = dict(status='stopped', detail='Camera is off.', device=None, meta={}, row=None,
                         session=0, seq=0, saved=0, skipped=0, lastDecision=None)
        self._importer = threading.Thread(target=self._import_loop, daemon=True, name='field-import')
        self._importer.start()

    def snapshot(self):
        with self._lock:
            out = dict(live=copy.deepcopy(self.live), imports=copy.deepcopy(list(self._jobs.values())[::-1]))
            self._camera_queue_status(out['live'])
            out['clips'] = self.lib.catalog()
        out['models'] = {'engine':'Portable ONNX · YOLOX + whole-body pose',
                         'analysisTargetHz':10, 'storage':str(self.lib.root)}
        return out

    def _camera_queue_status(self, live):
        drops = getattr(self._camera_source, 'dropped_outputs', None)
        if drops is not None:
            live['analysis_queue_dropped_outputs'] = drops

    def preview(self):
        with self._lock:
            return self.jpeg

    def preview_packet(self):
        """Metadata and JPEG are from one analyzed frame and one camera session."""
        with self._lock:
            row = self.live['row'] or {}
            return self.jpeg, self.live['session'], self.live['seq'], row.get('t')

    def _starting(self, stop, detail, meta):
        with self._lock:
            if stop.is_set():
                return False
            self.live.update(status='starting', detail=detail, meta=dict(meta))
            return True

    def start_live(self, device, rotation, require4k, ids):
        def validate(selected):
            if not selected.valid_ids(ids):
                raise ValueError('Use distinct ArUco 4×4/50 sticker IDs from 0 to 49.')
            return selected

        if self._admit_input is None:
            selected = validate(select_input(self._engine_factory))
        with self._lock:
            if self.shutdown_request.is_set() or self._live_thread and self._live_thread.is_alive():
                raise RuntimeError('A camera session is already active or stopping.')
            if self._admit_input is not None:
                selected = validate(self._admit_input())
            self._stop = threading.Event()
            self.jpeg = None
            self.live.pop('analysis_queue_dropped_outputs', None)
            self.live.update(status='starting', session=self.live['session']+1, seq=0, device=device, row=None,
                             meta={'require4k':require4k, 'rotation':rotation}, saved=0,
                             skipped=0, lastDecision=None, detail='Loading local inference models.')
            self._live_thread = threading.Thread(target=self._live_loop, args=(device,rotation,require4k,frozenset(ids),self._stop,selected,self.live['session']),
                                                  daemon=True, name='field-live')
            self._live_thread.start()

    def start_owned_mov_preview(self, opened, ids):
        """Consume (rotated size, queue) inside the caller's open_queued_live context.

        Join the returned thread before leaving that context. The caller owns the
        decoder supply and owner shutdown/drain; Studio never opens a MOV or executable.
        """
        size, reader = opened
        selected = select_input(self._engine_factory)
        if not selected.valid_ids(ids):
            raise ValueError('Use distinct ArUco 4×4/50 sticker IDs from 0 to 49.')
        with self._lock:
            if self.shutdown_request.is_set() or self._live_thread and self._live_thread.is_alive():
                raise RuntimeError('A camera session is already active or stopping.')
            self._stop = threading.Event()
            self.jpeg = None
            self.live.pop('analysis_queue_dropped_outputs', None)
            self.live.update(status='starting', detail='Starting local MOV preview.', device=None,
                             session=self.live['session']+1, seq=0, row=None, saved=0, skipped=0,
                             lastDecision=None, meta=dict(width=size[0], height=size[1], allowedIds=sorted(ids)))
            self._preview_reader = reader
            self._live_thread = threading.Thread(target=self._mov_preview_loop,
                args=(size, reader, selected, self._stop), daemon=True, name='field-mov-preview')
            self._live_thread.start()
            return self._live_thread

    def _mov_preview_loop(self, size, reader, selected, stop):
        import numpy as np
        fail = None
        try:
            engine = selected.create()
            first_us = last_us = connection = next_output = None
            gap_us = round(selected.max_gap * 1_000_000)
            for frame in reader:
                if stop.is_set():
                    break
                stamp = frame.stamp
                us, identity = stamp.capture_us, (stamp.source, stamp.clock)
                if (reader.dropped_outputs or stamp.epoch != 0 or stamp.reason is not None
                        or us is None or stamp.clock is None
                        or (next_output is not None and frame.output_index != next_output)
                        or (connection is not None and identity != connection)
                        or (last_us is not None and not 0 <= us - last_us <= gap_us)):
                    raise ValueError('Discontinuous MOV preview.')
                connection, next_output = identity, frame.output_index + 1
                image = np.frombuffer(frame.bgr, np.uint8).reshape(size[1], size[0], 3)
                if first_us is None:
                    first_us = us
                if us != last_us:
                    image, _ = engine.step(image, Fraction(us - first_us, 1_000_000))
                _, jpg = encode_preview(image)
                last_us = us
                with self._lock:
                    if stop.is_set():
                        break
                    if reader.dropped_outputs:
                        raise ValueError('Discontinuous MOV preview.')
                    self.jpeg = jpg
                    self.live.update(status='running', detail='Local MOV preview only.',
                                     row={'t': frame.playback_t}, seq=self.live['seq']+1)
        except Exception as exc:
            fail = str(exc)
        finally:
            try:
                reader.stop()
            except Exception as exc:
                fail = fail or str(exc)
            with self._lock:
                self._preview_reader = self.jpeg = None
                self.live.update(status='error' if fail else 'stopped', row=None,
                                 detail=fail or 'Local MOV preview ended.')

    def stop_live(self):
        with self._lock:
            reader = self._preview_reader
            if self._live_thread and self._live_thread.is_alive():
                self.jpeg = None
                detail = 'Stopping local MOV preview.' if reader is not None else 'Releasing the camera.'
                self.live.update(status='stopping', row=None, detail=detail)
                self._stop.set()
        if reader is not None:
            reader.stop()

    def _decision(self, message, saved=False):
        with self._lock:
            self.live['saved' if saved else 'skipped'] += 1
            self.live['lastDecision'] = message

    def _save(self, source, samples, cut, tag):
        try:
            export_pair(self.lib, source, samples, cut, f'Sticker {tag:02d}', 'live', tag)
            self._decision(f'Saved clean and overlay for sticker {tag}.', True)
        except Exception as exc:
            self._decision(f'Clip not saved: {exc}')

    def _live_loop(self, device, rotation, require4k, allowed, stop, selected, session):
        src = spool = None
        saves = []
        fail = None
        try:
            if shutil.disk_usage(self.lib.root).free < RESERVE:
                raise RuntimeError('Not enough free space for camera recording.')
            engine = selected.create()
            if stop.is_set():
                return
            meta = dict(require4k=require4k, rotation=rotation, allowedIds=sorted(allowed), targetHz=10)
            if not self._starting(stop, 'Opening the camera. Waiting for its first frame.', meta):
                return
            spool = self.lib.staging()
            src = self._camera(device, rotation=rotation, require4k=require4k, spool=spool)
            with self._lock:
                self._camera_source = src
            window = Window()
            wall = time.monotonic()
            frames, first = 0, True
            meta.update(width=src.width, height=src.height, fps=src.fps, analysisHz=0)
            detail = 'Local camera analysis.' if allowed else 'Analysis only. No registered sticker IDs.'
            last_index = None
            for timing, image in src.frames(stop):
                if stop.is_set():
                    break
                if first:
                    first = False
                    meta['input'] = dict(getattr(src, 'capture_info', {}))
                    if not self._starting(stop, 'First camera frame received. Preparing the live overlay.', meta):
                        break
                # The clean recording starts at the first input PTS, not at the first
                # preview that survived the analysis queue. Window and cut share that axis.
                source = timing if isinstance(timing, dict) else None
                capture = ((source['pts'] - source['originPts']) * Fraction(*source['timebase'])
                           if source is not None else timing)
                playback = source['playback'] if source is not None else capture
                repeated = source is not None and source['index'] == last_index
                if repeated:
                    row = {**row, 'cut': None, 'repeated': True}
                else:
                    overlay, row = engine.step(image, capture)
                    _, jpg = encode_preview(overlay)
                    row = compact(row)
                    for key in ('cut', 'evidence'):
                        if row.get(key):
                            row[key] = {k: float(v) if isinstance(v, Fraction) else v
                                        for k, v in row[key].items()}
                if source is not None:
                    last_index = source['index']
                    row['source'] = {**source, 't': float(capture)}
                row['t'] = float(capture)
                if not repeated:
                    window.append(Sample(float(capture), row, jpg))
                frames += not repeated
                elapsed = time.monotonic()-wall
                if elapsed >= 1:
                    meta['analysisHz'] = round(frames/elapsed,1)
                    frames, wall = 0, time.monotonic()
                    if shutil.disk_usage(self.lib.root).free < RESERVE:
                        raise RuntimeError('Camera stopped to protect the remaining disk space.')
                # Finish all candidate computation before its single acceptance point.
                decision = None
                save = False
                if row.get('cut'):
                    cut = confirmed_cut(row)
                    samples = window.slice(cut['start'], cut['end'])
                    tag = marker_for(samples, cut['takeoff'], cut['end'], allowed)
                    saves = [f for f in saves if not f.done()]
                    if not samples:
                        decision = 'Incomplete analysis window. No clip saved.'
                    elif tag is None:
                        decision = 'No unambiguous registered sticker. No clip saved.'
                    elif not _member_owns_attempt(session, cut, tag):
                        decision = 'Member ownership is unconfirmed. No clip saved.'
                    elif len(saves) >= 2:
                        decision = 'Export queue full. No partial clip saved.'
                    else:
                        save = True
                with self._lock:
                    # This one-way flag read orders acceptance against the capture readers.
                    if getattr(src, '_clock_discontinuous', False):
                        raise RuntimeError(getattr(src, '_clock_detail', None) or 'Camera input clock discontinuity; capture stopped.')
                    if stop.is_set():
                        break
                    self.jpeg = jpg
                    self.live.update(status='running', detail=detail, row={**row, 't': playback}, seq=self.live['seq']+1, meta=dict(meta))
                    if decision is not None:
                        self.live['skipped'] += 1
                        self.live['lastDecision'] = decision
                    elif save:
                        saves.append(self._export.submit(self._save,src,samples,cut,tag))
            if not stop.is_set():
                raise RuntimeError('The camera feed ended unexpectedly. Reconnect before restarting.')
        except Exception as exc:
            if not stop.is_set():
                fail = str(exc)
        finally:
            # Release the physical camera now, but keep its RAM-only media until registered
            # cuts queued before Stop have drained. close() erases even unread fragments.
            finish_capture = getattr(src, 'finish_capture', None)
            if finish_capture is not None:
                try:
                    finish_capture()
                except Exception as exc:
                    fail = fail or str(exc)
            for future in saves:
                try:
                    future.result()
                except Exception as exc:
                    fail = fail or str(exc)
            if src is not None:
                try:
                    src.close()
                except Exception as exc:
                    fail = fail or str(exc)
            if spool:
                shutil.rmtree(spool, ignore_errors=True)
            with self._lock:
                self.jpeg = None
                if getattr(src, '_clock_discontinuous', False):
                    fail = getattr(src, '_clock_detail', None) or 'Camera input clock discontinuity; capture stopped.'
                self._camera_queue_status(self.live)
                self._camera_source = None
                self.live.update(status='error' if fail else 'stopped', row=None, detail=fail or 'Camera is off.')

    def reserve_import(self, name):
        name = Path(name.replace('\\','/')).name.strip()
        if not name or len(name)>200 or Path(name).suffix.lower() not in FILE_TYPES:
            raise ValueError('Choose a MOV, MP4, M4V, MKV, AVI or WebM video.')
        with self._lock:
            if self.shutdown_request.is_set() or sum(j['status'] not in ('done','error') for j in self._jobs.values()) >= MAX_IMPORTS:
                raise RuntimeError('Import queue is full or shutting down.')
            for jid in list(self._jobs):
                if len(self._jobs)<=16:
                    break
                if self._jobs[jid]['status'] in ('done','error'):
                    del self._jobs[jid]
            jid = uuid.uuid4().hex
            if self._admit_input is not None:
                self._reserved_inputs[jid] = self._admit_input()
            self._jobs[jid]=dict(id=jid,name=name,status='uploading',detail='Reading local video.',progress=0,clips=0)
        return jid

    def job(self, jid, **kw):
        with self._lock:
            self._jobs[jid].update(kw)

    def begin_upload(self, name):
        with self._lock:
            jid = self.reserve_import(name)
            try:
                stage = self._uploads[jid] = self.lib.staging(import_cleanup=True)
                path = stage / ('source' + Path(name).suffix.lower())
                return jid, path, path.open('xb')
            except Exception as exc:
                self.abort_upload(jid, 'Local upload interrupted.')
                if isinstance(exc, OSError):
                    raise ValueError('Could not read the complete file.') from exc
                raise

    def abort_upload(self, jid, detail):
        with self._lock:
            self._reserved_inputs.pop(jid, None)
            stage = self._uploads.pop(jid, None)
            if stage is not None:
                self.lib.discard_import_stage(stage)
            self.job(jid,status='error',detail=detail)

    def submit_import(self, jid, path):
        with self._lock:
            if self.shutdown_request.is_set():
                self.abort_upload(jid, IMPORT_CLOSED)
                raise RuntimeError(IMPORT_CLOSED)
            item = (jid, path)
            if self._admit_input is not None:
                item += (self._reserved_inputs.pop(jid),)
            self.job(jid,status='queued',detail='Waiting for the local analyzer.')
            self._inbox.put(item)
            self._uploads.pop(jid, None)

    def _import_loop(self):
        while True:
            item=self._inbox.get()
            if item is None:
                break
            jid, path, *selection = item
            del item
            try:
                if self.shutdown_request.is_set():
                    raise RuntimeError('Import stopped.')
                self._process_file(jid,path,*selection)
            except Exception as exc:
                self.job(jid,status='error',detail=str(exc))
            finally:
                del selection  # Do not retain a completed admission while waiting for the next job.
                self.lib.discard_import_stage(path.parent)

    def _process_file(self, jid, path, selected=None):
        with self._lock:
            name = self._jobs[jid]['name']
        self.job(jid,status='analyzing',detail='Opening source and loading local models.')
        work = self.lib.staging(import_cleanup=True)
        try:
            records, missing = self._analyze_file(jid, name, path, work, selected)
            count = len(records) - 1  # The last record is always the full review.
            with self._lock:
                # A request before this read cancels; once admitted, finish the whole batch.
                if self.shutdown_request.is_set():
                    raise RuntimeError('Import stopped.')
                self.lib.publish(work, records)
                self.job(jid,status='done',progress=1,clips=count,
                         detail=f'{count} confirmed clip(s). Full operator review available.'+
                                (f' {missing} incomplete window(s) not exported.' if missing else ''))
        finally:
            self.lib.discard_import_stage(work)

    def _analyze_file(self, jid, name, path, work, selected):
        # FileSource probes on open and may decode the first frame.
        if self._admit_input is None:
            selected = select_input(self._engine_factory)
        engine = selected.create()
        with closing(self._file(path)) as source:
            duration=float(source.duration)
            if not 0 < duration <= 1800:
                raise ValueError('For this demo, import a video up to 30 minutes long.')
            records = []
            stage=self.lib.staging(work)
            window=Window()
            writer=DiagnosticVideo(stage/NAMES['overlay'])
            rows, cuts, missing = [],[],0
            try:
                for sample, reduced, capture_duration_us in file_samples(source, engine, self.shutdown_request, selected.max_gap):
                    t, row = sample.t, sample.row
                    writer.write(reduced,t)
                    window.append(sample); rows.append(trace_row(row,0))
                    if len(rows)==1:
                        (stage/NAMES['poster']).write_bytes(sample.jpg)
                    if row.get('cut'):
                        cut=confirmed_cut(row)
                        samples=window.slice(cut['start'],cut['end'])
                        if samples and samples[0].t == cut['start'] and samples[-1].t == cut['end']:
                            records.append(prepare_pair(self.lib, self.lib.staging(work), source, samples, cut,
                                                        f'{Path(name).stem} · {len(cuts)+1:02d}', 'import', None,
                                                        capture_duration_us=capture_duration_us))
                            cuts.append(cut.copy())
                        else:
                            missing+=1
                    if len(rows)%10==1 or row.get('cut'):
                        self.job(jid,progress=min(.99,t/duration),detail=f'{t:.1f}s / {duration:.1f}s analyzed.')
                    if len(rows)%50==1 and shutil.disk_usage(self.lib.root).free < RESERVE:
                        raise RuntimeError('Import stopped to protect remaining disk space.')
            finally:
                writer.close()
            if self.shutdown_request.is_set():
                raise RuntimeError('Import stopped.')
            if not rows or duration-rows[-1]['t'] > 1.0:
                raise RuntimeError('Source ended before all expected frames could be analyzed.')
            records.append(self.lib.prepare_record(stage, name=name, source='import', kind='source-review', start=0,
                                          end=duration, ownership='operator-only', marker=None, rows=rows, cuts=cuts))
            return records, missing

    def close(self):
        with self._lock:
            self.shutdown_request.set()
            self._inbox.put(None)
            self._reserved_inputs.clear()
            for jid in list(self._uploads):
                self.abort_upload(jid, IMPORT_CLOSED)
        try:
            self.stop_live()
        except Exception as stop_error:
            try:
                self._close_resources()
            except Exception as cleanup_error:
                raise stop_error from cleanup_error
            raise
        self._close_resources()

    def _close_resources(self):
        # Workers may still use the pool or library after Stop. Join outside the lock.
        if self._live_thread:
            self._live_thread.join()
        self._importer.join()
        self._export.shutdown(wait=True)
        self.lib.close()
