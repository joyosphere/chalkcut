"""Portable local inference. Coordinates and event times always refer to source frames.

Weights are local assets, never downloaded implicitly. This is an inspection engine,
not an assertion of independently measured accuracy or delivery authorization.
"""
from base64 import urlsafe_b64encode
from collections import deque
from contextlib import contextmanager
from fractions import Fraction
from hashlib import sha256
from importlib import metadata
from inspect import getfile
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import platform
import re
import time

# Adjacent observations down to 3 Hz may support one bounded interval.
# Longer gaps are discontinuities, not elapsed evidence.
MAX_OBSERVATION_GAP = .350001
# Diagnostic colours drawn into overlay frames. The review legend in index.html names the same values.
OVERLAY_COLORS_BGR = {"mat": (0, 190, 255), "person": (170, 235, 180), "left": (255, 230, 0), "right": (220, 120, 255), "other": (205, 210, 200)}
LEFT_JOINTS = (5, 7, 9, 11, 13, 15, 17, 18, 19)  # COCO-WholeBody: arm, leg, big toe, small toe, heel.
RIGHT_JOINTS = (6, 8, 10, 12, 14, 16, 20, 21, 22)


class Decision:
    """PTS-based hysteresis; absent evidence never manufactures a landing."""
    def __init__(self):
        self.last = None
        self.active = False
        self.takeoff = self.air = self.contact = self.missing = None
        self.weighted = self.down = 0.0
        self.ledger = deque()
        self.anchors = [None, None]
        self.strong = self.fast = None
        self.cue_missing = None
        self.air_credit = 0.0
        self.previous_air = False
        self.reason = 'Awaiting observed person and mat boundary'
        self.state = 'UNKNOWN'

    def reset_contact(self):
        self.contact = self.strong = self.fast = None
        self.cue_missing = None
        self.ledger.clear()
        self.weighted = self.down = 0.0

    def step(self, t, left='UNKNOWN', right='UNKNOWN', *, valid=True,
             shins=(False, False), thighs=(False, False), low=(False, False),
             reliable_bilateral=False, terminal_edge_contact=False, reset=False):
        if self.last is not None and t <= self.last:
            raise ValueError('Source PTS must increase strictly')
        dt = 0.0 if self.last is None else t - self.last
        self.last = t
        cut = None
        pair = (left, right)
        air = valid and pair == ('UP', 'UP')
        down = valid and pair == ('DOWN', 'DOWN')
        vote = 'AIR' if air else 'MAT' if down else 'TRANSITION' if valid and 'UNKNOWN' not in pair else 'UNKNOWN'
        if reset:
            self.active = False
            self.takeoff = self.air = self.missing = None
            self.air_credit = 0.0
            self.previous_air = False
            self.anchors = [None, None]
            self.reset_contact()
            self.state = 'UNKNOWN'
            self.reason = 'Geometry or subject changed; unresolved attempt discarded'
            return self.row(t, pair, vote, cut)
        if not valid:
            self.missing = t if self.missing is None else self.missing
            self.air = None
            self.air_credit = 0.0
            self.previous_air = False
            self.fast = None
            self.ledger.append((t, 0.0, False))
            # Unknown holds briefly but never earns duration credit.
            if t - self.missing > .10 + 1e-8:
                self.reset_contact()
            if t - self.missing > 1.5:
                self.active = False
                self.takeoff = None
                self.state = 'UNKNOWN'
            self.reason = 'Missing or ambiguous person / boundary; no landing inferred'
            return self.row(t, pair, vote, cut)
        self.missing = None
        if not self.active:
            if air:
                if self.air is None or dt > MAX_OBSERVATION_GAP:
                    self.air = t
                    self.air_credit = 0.0
                elif self.previous_air:
                    self.air_credit += dt
                self.previous_air = True
                self.state = 'TRANSITION'
                self.reason = 'Confirming bilateral feet above boundary'
                if self.air_credit >= 1.0 - 1e-8:
                    self.takeoff = self.air
                    self.active = True
                    self.state = 'CLIMBING'
                    self.reason = 'Bilateral UP held for 1.0 seconds'
            else:
                self.air = None
                self.air_credit = 0.0
                self.previous_air = False
                self.state = 'ON_THE_MAT' if down else 'TRANSITION' if vote == 'TRANSITION' else 'UNKNOWN'
            return self.row(t, pair, vote, cut)
        self.state = 'CLIMBING'
        if air:
            self.reset_contact()
            self.reason = 'Bilateral UP refutes pending landing'
            return self.row(t, pair, vote, cut)
        for i in range(2):
            if pair[i] == 'DOWN' or low[i]:
                self.anchors[i] = t
        shin = any(shins[i] and self.anchors[i] is not None and t - self.anchors[i] <= .300001 for i in range(2))
        thigh = (self.contact is not None and self.strong is not None
                 and t - self.strong <= .300001
                 and any(thighs[i] and self.anchors[i] is not None
                         and t - self.anchors[i] <= .300001 for i in range(2)))
        cue = 'sole' if down else 'shin' if shin else 'thigh' if thigh else 'unknown'
        weight = 1.0 if down else .60 if shin or thigh else 0.0
        if not weight:
            self.cue_missing = t if self.cue_missing is None else self.cue_missing
            if t - self.cue_missing > .10 + 1e-8:
                self.reset_contact()
                self.cue_missing = t
        else:
            self.cue_missing = None
        if cue in ('sole', 'shin'):
            self.strong = t
        if weight and self.contact is None:
            self.contact = t
        if self.ledger and dt <= MAX_OBSERVATION_GAP:
            prev_t, prev_w, prev_down = self.ledger[-1]
            self.ledger.append((t, weight, down))
        else:
            if self.ledger:
                self.reset_contact()
                if weight:
                    self.contact = t
                    if cue in ('sole', 'shin'):
                        self.strong = t
            self.ledger.append((t, weight, down))
        # Integrate adjacent observations only, trimming partial intervals exactly.
        while len(self.ledger) > 1 and self.ledger[1][0] <= t - .80:
            self.ledger.popleft()
        self.weighted = self.down = 0.0
        for a, b in zip(self.ledger, list(self.ledger)[1:]):
            span = max(0.0, b[0] - max(a[0], t - .80))
            if b[0] - a[0] <= MAX_OBSERVATION_GAP:
                self.weighted += span * min(a[1], b[1])
                self.down += span if a[2] and b[2] else 0.0
        # One terminal observation may support toes clipped by the image edge,
        # but cannot start or prolong the direct bilateral confirmation chain.
        terminal_confirmed = (terminal_edge_contact and down and self.fast is not None
                              and 0 < dt <= MAX_OBSERVATION_GAP
                              and t - dt - self.fast >= .20 - 1e-8
                              and t - self.fast >= .30 - 1e-8)
        if reliable_bilateral and down:
            self.fast = t if self.fast is None or dt > MAX_OBSERVATION_GAP else self.fast
        else:
            self.fast = None
        confirmed = (self.weighted >= .50 - 1e-8 and self.down >= .10 - 1e-8 and cue in ('sole', 'shin')) or (self.fast is not None and t - self.fast >= .30 - 1e-8) or terminal_confirmed
        if confirmed and self.contact is not None:
            landing = self.contact
            if self.takeoff is not None and landing - self.takeoff >= 3.0 - 1e-8:
                cut = {'start': max(0.0, self.takeoff - 1.0), 'end': landing, 'takeoff': self.takeoff}
                self.reason = 'Landing confirmed; qualifying clip'
            else:
                self.reason = 'Landing confirmed; climb shorter than 3 seconds discarded'
            self.active = False
            self.takeoff = self.air = None
            self.state = 'ON_THE_MAT'
            result = self.row(t, pair, vote, cut)
            self.reset_contact()
            return result
        self.reason = 'Accumulating observed mat contact' if self.contact is not None else 'Climbing; no reliable landing evidence'
        return self.row(t, pair, vote, cut)

    def row(self, t, pair, vote, cut):
        return dict(t=float(t), state=self.state, left=pair[0], right=pair[1], vote=vote,
                    cut=cut, evidence=dict(start=self.takeoff, landing_first=self.contact,
                    landing_weighted_seconds=round(self.weighted, 4), bilateral_down_seconds=round(self.down, 4),
                    air_elapsed=round(self.air_credit, 4) if self.air is not None else 0.0,
                    reliable_bilateral_elapsed=round(float(t-self.fast), 4) if self.fast is not None else 0.0, reason=self.reason))


def edge_occluded_sole(raw, visible, ankle, heel, toes, width, height, distance, band):
    """A measured heel plus ankle, never an ankle substituted for a sole.

    Only genuine out-of-image toe coordinates qualify, not low confidence or
    interior missing landmarks. Confidence is the existing visibility contract.
    Temporal eligibility belongs to Decision, not this geometry predicate.
    """
    return (visible[heel] and visible[ankle]
            and all(not visible[j] and (raw[j][0] < 0 or raw[j][0] >= width
                    or raw[j][1] < 0 or raw[j][1] >= height) for j in toes)
            and distance(heel) > band and distance(ankle) > band)


def seam_color(frame, boxes):
    """Robust straight wall/mat seam from bottom-connected color/edge evidence.

    Returns no boundary rather than a fabricated image-bottom line. The straight
    fit deliberately rejects curves; angled/piecewise walls remain a limitation.
    """
    import cv2 as cv
    import numpy as np
    h, w = frame.shape[:2]
    v = cv.cvtColor(cv.medianBlur(frame, 5), cv.COLOR_BGR2LAB).astype('float32')
    pts = []
    xs = list(range(8, w-7, 12))
    for x in xs:
        col = np.median(v[:, x-4:x+5], axis=1)
        good = np.ones(h, bool)
        for x0, y0, x1, y1 in boxes:
            if x0-3 <= x <= x1+3:
                good[max(0, int(y0)-2):min(h, int(y1)+3)] = False
        band = col[-30:][good[-30:]]
        if len(band) < 10:
            continue
        d = col - np.median(band, axis=0)
        similar = (np.hypot(d[:, 1], d[:, 2]) < 15) & (abs(d[:, 0]) < 78)
        prop = np.cumsum((good & similar)[::-1])[::-1] / np.maximum(1, np.cumsum(good[::-1])[::-1])
        idx = np.arange(5, h-5)
        score = np.linalg.norm(col[10:]-col[:-10], axis=1)
        valid = (idx > h*.48) & (idx < h*.975) & (prop[idx+5] > .89) & good[idx] & good[idx+5] & good[idx-5]
        if valid.any():
            j = np.argmax(np.where(valid, score, -1))
            if score[j] >= 14:
                pts.append((x, idx[j]))
    if len(pts) < 10:
        return None
    x, y = np.array(pts).T
    i, j = np.triu_indices(len(x), 1)
    keep = x[j]-x[i] > 60
    i, j = i[keep], j[keep]
    if not len(i):
        return None
    a = (y[j]-y[i])/(x[j]-x[i]); b = y[i]-a*x[i]
    residual = abs(a[:, None]*x+b[:, None]-y)
    inside = residual < 5.5
    broad = np.max(np.where(inside, x, -500), axis=1)-np.min(np.where(inside, x, 500), axis=1) > .70*w
    rank = inside.sum(1)-.0001*np.minimum(residual, 20).sum(1)
    rank[~broad] = -1000
    k = rank.argmax()
    if not broad[k] or inside[k].sum() < len(xs)*.48:
        return None
    slope, offset = np.polyfit(x[inside[k]], y[inside[k]], 1)
    line = slope*np.arange(w)+offset
    return line if abs(slope) <= .75 and line.min() >= h*.41 and line.max() <= h*.995 else None


def seam_contour(frame, boxes):
    """Fit a widely supported colour seam, without using person-covered pixels."""
    import itertools
    import numpy as np
    h,w=frame.shape[:2]; step=max(2,w//24); k=max(1,h//160)
    points=[]; lo,hi=h//2,h*95//100
    for a in range(0,w-step+1,step):
        v=np.median(frame[:,a:a+step],axis=1)
        visible=np.ones(h,bool)
        for l,u,r,b in boxes:
            if l<a+step and r>=a: visible[max(0,int(u)-k):min(h,int(b)+k+1)]=False
        base=v[-h//10:][visible[-h//10:]]
        if not len(base):continue
        diff=v-np.median(base,axis=0)
        alike=(np.ptp(diff,axis=1)<32)&(abs(diff.mean(axis=1))<65)
        count=visible[::-1].cumsum()[::-1]
        support=((alike&visible)[::-1].cumsum()[::-1]/np.maximum(1,count))>.94
        score=np.linalg.norm(v[lo+k:hi+k]-v[lo-k:hi-k],axis=1)
        score*=support[lo+k:hi+k]&visible[lo-k:hi-k]&visible[lo+k:hi+k]&visible[lo:hi]
        if score.max()>=18:points.append((a+step/2,lo+int(score.argmax())))
    if len(points)<6:return None,'unknown',0
    x,y=np.array(points).T; grid=np.arange(w)
    def fit(indices):
        # Extrapolate outer segments to the image edges as well.
        slopes=np.diff(y[indices])/np.diff(x[indices])
        def predict(z):
            j=np.clip(np.searchsorted(x[indices],z)-1,0,len(indices)-2)
            return y[indices][j]+slopes[j]*(z-x[indices][j])
        err=abs(y-predict(x)); ok=err<=6
        broad=ok.any() and np.ptp(x[ok])>=w*.65
        return (int(ok.sum()) if broad else 0,-np.minimum(err,20).sum()),predict
    def best(size):
        return max((fit(list(i)) for i in itertools.combinations(range(len(x)),size)),key=lambda row:row[0])
    (n,_),predict=best(2);kind='straight'
    if n<.8*len(x):
        (nb,_),alternate=best(3)
        if nb>=n+3:n,predict,kind=nb,alternate,'bent'
    confidence=n/(w//step)
    return (predict(grid),kind,confidence) if confidence>=.5 else (None,'unknown',confidence)


def background_motion(previous, current, mask=None):
    """Require spatially distributed, coherent background flow, not one seam fit."""
    import cv2 as cv
    import numpy as np
    if previous is None:
        return False, 0.0
    points = cv.goodFeaturesToTrack(previous, 160, .02, 12, mask=mask)
    if points is None or len(points) < 20:
        return False, 0.0
    following, status, _ = cv.calcOpticalFlowPyrLK(previous, current, points, None)
    good = status.ravel().astype(bool)
    a, b = points[good, 0], following[good, 0]
    if len(a) < 20:
        return False, 0.0
    shift = np.median(b-a, axis=0)
    coherent = np.linalg.norm((b-a)-shift, axis=1) < 2.5
    support = float(coherent.mean())
    selected = a[coherent]
    h, w = current.shape
    broad = (len(selected) >= 20 and np.ptp(selected[:, 0]) > .55*w
             and np.ptp(selected[:, 1]) > .40*h)
    return bool(broad and support >= .75 and np.linalg.norm(shift) > 12), support


def _pose_input_size(session):
    inputs = session.get_inputs()
    if len(inputs) != 1:
        raise RuntimeError(f'Expected one pose input, got {len(inputs)}')
    shape = inputs[0].shape
    # The local RTMPose wrapper feeds one image per call. Keep the ORT
    # declaration intact for session pins; normalize only our size check.
    if isinstance(shape, (list, tuple)) and shape and shape[0] == 'batch':
        shape = (1, *shape[1:])
    if (not isinstance(shape, (list, tuple)) or not all(type(d) is int for d in shape)
            or tuple(shape) not in ((1, 3, 256, 192), (1, 3, 384, 288))):
        raise RuntimeError(f'Unsupported pose input shape: {inputs[0].shape!r}; expected single-image NCHW')
    # ONNX declares height before width; RTMPose takes (width, height).
    return shape[3], shape[2]


def _require_embedded_onnx(blob):
    try:
        from onnx import ModelProto, TensorProto
        from google.protobuf.message import DecodeError
    except ImportError as exc:
        raise RuntimeError('Pinned models require the optional onnx parser') from exc
    try:
        model = ModelProto.FromString(blob)  # Parse only; never resolve external data.
    except DecodeError as exc:
        raise RuntimeError('Invalid ONNX model bytes') from exc
    # ORT auto-detects its own FlatBuffer format by this identifier for byte inputs.
    if not model.HasField('graph') or blob[4:8] == b'ORTM':
        raise RuntimeError('Expected an embedded ONNX graph')

    def check(message):
        if isinstance(message, TensorProto):
            if message.external_data or message.data_location == TensorProto.EXTERNAL:
                raise RuntimeError('Pinned ONNX models may not use external tensor data')
            return
        for field, value in message.ListFields():
            if field.message_type is not None:
                for child in value if field.is_repeated else (value,):
                    check(child)
    check(model)


@contextmanager
def _model_sources(det, pose):
    """Yield ORT inputs, rtmlib paths, and the verified detector/pose pair."""
    paths = (det, pose)
    keys = ('CHALKCUT_DETECTOR_SHA256', 'CHALKCUT_POSE_SHA256')
    expected = tuple(os.environ.get(key) for key in keys)
    if expected == (None, None):
        yield paths, paths, None
        return
    if not all(value and re.fullmatch('[0-9a-fA-F]{64}', value) for value in expected):
        raise RuntimeError(f'Set both {keys[0]} and {keys[1]} to approved SHA-256 hex digests')
    blobs = tuple(Path(path).read_bytes() for path in paths)
    hashes = tuple(sha256(blob).hexdigest() for blob in blobs)
    for key, actual, pin in zip(keys, hashes, expected):
        if actual != pin.lower():
            raise RuntimeError(f'Model bytes do not match {key}')
    for blob in blobs:
        _require_embedded_onnx(blob)
    with TemporaryDirectory(prefix='chalkcut-models-') as tmp:
        copies = (str(Path(tmp)/'detector.onnx'), str(Path(tmp)/'pose.onnx'))
        for copy, blob in zip(copies, blobs):
            Path(copy).write_bytes(blob)
        yield blobs, copies, hashes


def _rtmlib_version(*wrappers):
    """Only attribute a wheel version to wrapper sources owned by that installation."""
    error = "Cannot verify the loaded rtmlib wrappers against the installed distribution"
    try:
        dist = metadata.distribution("rtmlib")
        version = dist.metadata.get("Version")
        if not version:
            raise RuntimeError(error)
        files = {Path(f.locate()).resolve(): f for f in dist.files or () if f.suffix == ".py"}
        for wrapper in wrappers:
            source = Path(getfile(wrapper)).resolve()
            entry = files.get(source)
            if entry is None or entry.hash is None or entry.hash.mode != "sha256":
                raise RuntimeError(error)
            digest = urlsafe_b64encode(sha256(source.read_bytes()).digest()).decode("ascii").rstrip("=")
            if digest != entry.hash.value:
                raise RuntimeError(error)
    except (metadata.PackageNotFoundError, OSError, TypeError, ValueError) as exc:
        raise RuntimeError(error) from exc
    return version


def _session_record(role, digest, size, session):
    def ports(nodes):
        return [dict(name=node.name, shape=node.shape, type=node.type) for node in nodes]

    options = session.get_session_options()
    return dict(role=role, sha256=digest, size=size,
                inputs=ports(session.get_inputs()), outputs=ports(session.get_outputs()),
                providers=session.get_providers(), provider_options=session.get_provider_options(),
                intra_op_num_threads=options.intra_op_num_threads, inter_op_num_threads=options.inter_op_num_threads)


class Engine:
    @property
    def input_manifest(self):
        """Immutable Field admission record, or None outside release-pinned inputs."""
        return self._input_manifest

    @property
    def input_sha256(self):
        return sha256(self.input_manifest).hexdigest() if self.input_manifest is not None else None

    @property
    def session_manifest(self):
        """Canonical JSON bytes for this input's pinned sessions, or None."""
        return self._session_manifest

    @property
    def session_sha256(self):
        if self.session_manifest is not None:
            return sha256(self.session_manifest).hexdigest()
        return None

    def __init__(self, *, sticker_detector=None, require_pinned_models=False):
        self._input_manifest = None
        if sticker_detector is None:
            from .stickers import printed_sticker_detector as sticker_detector
        import cv2 as cv
        import numpy as np
        from rtmlib import YOLOX, RTMPose
        self.cv, self.np = cv, np
        root = Path(os.environ.get('CHALKCUT_MODEL_DIR', Path.home()/'Movies/chalkcut-W2l-portable-private/models')).expanduser()
        def model(env, pattern):
            override = os.environ.get(env)
            path = Path(override).expanduser() if override else next(root.glob(pattern), None)
            if path is None or not path.is_file():
                raise RuntimeError(f'Missing real inference weight: {env}; searched {root / pattern}')
            return str(path)
        det = model('CHALKCUT_DETECTOR_MODEL', '20230928/**/*.onnx')
        pose = model('CHALKCUT_POSE_MODEL', 'challenger/end2end.onnx')
        import onnxruntime as ort
        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, int(os.environ.get('CHALKCUT_INFERENCE_THREADS', '2')))
        options.inter_op_num_threads = 1
        expected_session = os.environ.get("CHALKCUT_SESSION_SHA256")
        with _model_sources(det, pose) as (inputs, wrappers, self.model_sha256):
            if (require_pinned_models or expected_session is not None) and self.model_sha256 is None:
                pin = "CHALKCUT_INPUT_RELEASE" if require_pinned_models else "CHALKCUT_SESSION_SHA256"
                raise RuntimeError(f"{pin} requires both approved model hashes")
            det_session, pose_session = (ort.InferenceSession(src, sess_options=options, providers=['CPUExecutionProvider'])
                                         for src in inputs)
            self.detector = YOLOX(wrappers[0], model_input_size=(416,416), score_thr=.4, backend='onnxruntime', device='cpu')
            self.detector.session = det_session
            self.pose = RTMPose(wrappers[1], model_input_size=_pose_input_size(pose_session), backend='onnxruntime', device='cpu')
            self.pose.session = pose_session
            self._session_manifest = None
            if self.model_sha256 is not None:
                sessions = [_session_record("detector", self.model_sha256[0], len(inputs[0]), self.detector.session),
                            _session_record("pose", self.model_sha256[1], len(inputs[1]), self.pose.session)]
                versions = dict(python=platform.python_version(), onnxruntime=ort.__version__,
                                opencv=cv.__version__, numpy=np.__version__, rtmlib=_rtmlib_version(YOLOX, RTMPose))
                manifest = dict(schema="chalkcut.model-sessions.v1", versions=versions, sessions=sessions)
                self._session_manifest = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("ascii")
                if expected_session is not None and self.session_sha256 != expected_session.lower():
                    raise RuntimeError("Final sessions do not match CHALKCUT_SESSION_SHA256")
        self.tags = sticker_detector(cv)
        self.decision = Decision()
        self.box = self.previous_gray = self.line = None
        self.line_seen = self.tag_since = self.tag_last = None
        self.tag_id = None
        self.tag_count = 0
        self.scan = -1.0
        self.boundary_candidate = None
        self.boundary_candidate_count = 0

    @staticmethod
    def iou(a,b):
        area = lambda z: max(0,z[2]-z[0])*max(0,z[3]-z[1])
        common = max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
        return common/max(1e-9,area(a)+area(b)-common)

    def detect(self, frame):
        np = self.np
        from rtmlib.tools.object_detection.post_processings import multiclass_nms
        image, ratio = self.detector.preprocess(frame)
        output = self.detector.inference(image)[0].copy()
        if output.shape[-1] == 5:
            return [list(r[:4]/ratio) for r in output[0] if r[4] >= .4]
        grids, strides = [], []
        for s in (8,16,32):
            x,y = np.meshgrid(np.arange(416//s), np.arange(416//s))
            g = np.stack((x,y),2).reshape(1,-1,2)
            grids.append(g); strides.append(np.full((*g.shape[:2],1),s))
        stride = np.concatenate(strides,1)
        output[...,:2] = (output[...,:2]+np.concatenate(grids,1))*stride
        output[...,2:4] = np.exp(output[...,2:4])*stride
        z = output[0]; b = z[:,:4]
        xy = np.column_stack((b[:,0]-b[:,2]/2,b[:,1]-b[:,3]/2,b[:,0]+b[:,2]/2,b[:,1]+b[:,3]/2))/ratio
        dets,_ = multiclass_nms(xy,z[:,4:5]*z[:,5:],nms_thr=.45,score_thr=.4)
        return [r[:4].tolist() for r in dets if int(r[5]) == 0] if dets is not None else []

    def step(self, frame_bgr, pts_seconds):
        cv, np = self.cv, self.np
        t = pts_seconds if isinstance(pts_seconds, Fraction) else float(pts_seconds)
        h,w = frame_bgr.shape[:2]
        if h < 32 or w < 32:
            raise ValueError('Source frame is too small')
        begin = time.perf_counter()
        boxes = self.detect(frame_bgr)
        # A single-target demo must refuse ambiguity instead of guessing a climber.
        overlapping = [b for b in boxes if self.box is not None and self.iou(b, self.box) >= .30]
        box = overlapping[0] if len(overlapping) == 1 else boxes[0] if len(boxes) == 1 else None
        track_conflict = len(overlapping) > 1 or (len(boxes) > 1 and box is None)
        changed = box is not None and self.box is not None and self.iou(box,self.box) < .10
        small = cv.resize(frame_bgr, (360,640))
        gray = cv.cvtColor(small, cv.COLOR_BGR2GRAY)
        motion_mask = np.full(gray.shape, 255, dtype='uint8')
        for b in boxes + ([self.box] if self.box is not None else []):
            x0,y0,x1,y1 = b
            cv.rectangle(motion_mask, (max(0,int(x0*360/w)-8),max(0,int(y0*640/h)-8)),
                         (min(359,int(x1*360/w)+8),min(639,int(y1*640/h)+8)), 0, -1)
        moved, motion_support = background_motion(self.previous_gray, gray, motion_mask)
        self.previous_gray = gray
        if moved:
            self.line = self.line_seen = None
        if t >= self.scan or self.line is None:
            candidates = [[b[0]*360/w,b[1]*640/h,b[2]*360/w,b[3]*640/h] for b in boxes]
            fresh = seam_color(small,candidates)
            # A piecewise-linear, broad-support fit complements the straight LAB
            # seam when the wall/mat junction turns a corner. Both use measured
            # bottom-connected image evidence and exclude detected people.
            contour, _, support = seam_contour(small, candidates)
            if contour is not None and support >= .67:
                fresh = contour
            if fresh is not None:
                jump = self.line is not None and np.max(abs(fresh-self.line)) > 12
                if jump:
                    # An estimator disagreement is not camera-motion evidence.
                    # Keep the last measured seam briefly, requiring three mutually
                    # consistent alternatives before accepting changed geometry.
                    if self.boundary_candidate is not None and np.max(abs(fresh-self.boundary_candidate)) <= 6:
                        self.boundary_candidate_count += 1
                    else:
                        self.boundary_candidate_count = 1
                    self.boundary_candidate = fresh
                    if self.boundary_candidate_count >= 3:
                        self.line = fresh
                        self.line_seen = t
                        # A repeatable seam refinement does not establish camera motion.
                        # Only independently measured broad background flow resets a climb.
                        self.boundary_candidate = None
                        self.boundary_candidate_count = 0
                    elif self.line_seen is not None and t-self.line_seen > .60:
                        self.line = None
                else:
                    self.line = fresh
                    self.line_seen = t
                    self.boundary_candidate = None
                    self.boundary_candidate_count = 0
            elif self.line_seen is not None and t-self.line_seen > .60:
                self.line = None
            self.scan = t+.20
        raw = []
        visible = []
        if box is not None:
            prep, center, scale = self.pose.preprocess(frame_bgr,box)
            logits = self.pose.inference(prep)
            xy,_ = self.pose.postprocess(logits,center,scale)
            q = np.minimum(logits[0].max(-1),logits[1].max(-1))[0]
            vv = []
            for axis,sigma in zip(logits,(6.,6.93)):
                z = axis*(150*sigma); z -= z.max(-1,keepdims=True)
                ex = np.exp(z); vv.append((ex/ex.sum(-1,keepdims=True)).max(-1))
            vis = np.minimum(*vv)[0]
            raw = np.column_stack((xy[0],q)).tolist()
            for j,(x,y,score) in enumerate(raw):
                visible.append(bool(score>=.5 and vis[j]>=.5 and .02*w<=x<=.98*w and .02*h<=y<=.98*h and center[0]-scale[0]/2<=x<=center[0]+scale[0]/2 and center[1]-scale[1]/2<=y<=center[1]+scale[1]/2))
        feet = ['UNKNOWN','UNKNOWN']; shins=[False,False]; thighs=[False,False]; low=[False,False]; reliable_bilateral=False; terminal_edge_contact=False
        if len(raw) == 133 and self.line is not None:
            def distance(j):
                x,y,_=raw[j]
                return float(y*640/h-np.interp(x*360/w,np.arange(360),self.line))
            shank=max([.18*(box[3]-box[1])*640/h,*[float(np.linalg.norm((np.array(raw[k][:2])-raw[a][:2])*[360/w,640/h])) for k,a in ((13,15),(14,16)) if visible[k] and visible[a]]])
            band=max(3.,.05*shank)
            def crosses(a,b):
                return visible[a] and visible[b] and min(distance(a),distance(b)) < -band and max(distance(a),distance(b)) > band
            reliable_feet=[]
            edge_feet=[]
            for i,(hip,knee,ankle,heel,toes) in enumerate(((11,13,15,19,(17,18)),(12,14,16,22,(20,21)))):
                # Missing one toe is not missing the entire observed foot. Use
                # measured sole points, with an ankle companion for a lone point.
                ids=[j for j in (heel,*toes) if visible[j]]
                good=bool(ids) and (len(ids)>=2 or visible[ankle])
                companions=ids if len(ids)>=2 else ids+[ankle]
                reach=all(np.linalg.norm((np.array(raw[a][:2])-raw[b][:2])*[360/w,640/h]) <= .9*shank for a in companions for b in companions)
                ds=[distance(j) for j in ids]
                if good and reach:
                    # True sign at measured boundary, not a broad positive 'down' band.
                    feet[i]='UP' if max(ds)<-band else 'DOWN' if min(ds)>band else 'GUARD'
                    low[i]=feet[i] in ('DOWN','GUARD')
                shins[i]=crosses(knee,ankle)
                thighs[i]=crosses(hip,knee)
                reliable_feet.append(good and reach and len(ids)>=2 and feet[i] == 'DOWN')
                edge_feet.append(good and reach and feet[i] == 'DOWN' and
                    edge_occluded_sole(raw, visible, ankle, heel, toes, w, h, distance, band))
            reliable_bilateral=all(reliable_feet) and self.boundary_candidate_count == 0
            terminal_edge_contact=(self.boundary_candidate_count == 0 and
                ((reliable_feet[0] and edge_feet[1]) or (edge_feet[0] and reliable_feet[1])))
        marker = None
        # Decode native pixels only inside the selected subject ROI: preserve distant
        # tag detail without running multi-megapixel pose or full-frame tag search.
        corners, ids = [], None
        if box is not None:
            x0,y0,x1,y1 = box
            rx,ry = max(0,int(x0)),max(0,int(y0))
            rx1,ry1 = min(w,int(x1)+1),min(h,int(y1)+1)
            if rx1>rx and ry1>ry:
                corners, ids, _ = self.tags.detectMarkers(cv.cvtColor(frame_bgr[ry:ry1,rx:rx1],cv.COLOR_BGR2GRAY))
                corners = [p + np.array([rx,ry],dtype='float32') for p in corners]
        matches=[]
        torso = None
        if raw and all(visible[j] for j in (5, 6, 11, 12)):
            torso = cv.convexHull(np.array([raw[j][:2] for j in (5, 6, 12, 11)], dtype='float32'))
        if box is not None and ids is not None and len(ids) == 1 and torso is not None:
            for points, ident in zip(corners,ids.ravel()):
                points=points.reshape(-1,2)
                # All corners must be on the selected person's central torso box.
                x0,y0,x1,y1=box
                if all(x0+.1*(x1-x0)<x<x1-.1*(x1-x0) and y0+.12*(y1-y0)<y<y0+.78*(y1-y0) and cv.pointPolygonTest(torso,(float(x),float(y)),False)>=0 for x,y in points):
                    matches.append(int(ident))
        marker_conflict = ids is not None and len(set(int(i) for i in ids.ravel())) > 1
        if len(matches)==1 and self.tag_id is not None and matches[0] != self.tag_id:
            marker_conflict = True
        if len(matches)==1 and not (changed or moved or marker_conflict):
            ident=matches[0]
            if ident!=self.tag_id or self.tag_last is None or t-self.tag_last>MAX_OBSERVATION_GAP:
                self.tag_id,self.tag_since,self.tag_count=ident,t,0
            self.tag_last=t; self.tag_count+=1
            if self.tag_count>=3 and t-self.tag_since>=.30-1e-8:
                marker=ident
        else:
            self.tag_id=self.tag_since=self.tag_last=None; self.tag_count=0
        row=self.decision.step(t,*feet,valid=box is not None and self.line is not None and not moved,
                               shins=shins,thighs=thighs,low=low,reliable_bilateral=reliable_bilateral,
                               terminal_edge_contact=terminal_edge_contact,reset=changed or moved)
        row.update(person=box is not None,mat=self.line is not None,marker=marker,
                   marker_conflict=bool(marker_conflict),track_conflict=bool(track_conflict or changed),
                   ambiguous=bool(marker_conflict or track_conflict or changed or len(matches)>1),
                   keypoints=raw,box=[float(v) for v in box] if box is not None else None,
                   mat_line=[[float(x*w/360),float(self.line[x]*h/640)] for x in range(0,360,12)] if self.line is not None else [],
                   inference_ms=round((time.perf_counter()-begin)*1000,2),
                   model='portable YOLOX + RTMW-l wholebody; appearance is not biometric identity')
        row['evidence'].update(reliable_bilateral=bool(reliable_bilateral), terminal_edge_contact=bool(terminal_edge_contact), marker_samples=self.tag_count, marker_reason='Single tag contained in observed torso for at least 0.30s' if marker is not None else 'No stable unambiguous torso-associated tag', camera_motion=bool(moved), background_motion_support=round(motion_support, 3), boundary_candidate_samples=self.boundary_candidate_count, boundary_method='Broad-support straight/piecewise color-edge fit; no synthetic fallback')
        self.box=box if box is not None else self.box
        display_scale=min(1.,960/max(h,w))
        out=cv.resize(frame_bgr,(round(w*display_scale),round(h*display_scale))) if display_scale<1 else frame_bgr.copy()
        def point(p):
            return tuple(int(v*display_scale) for v in p[:2])
        if row['mat_line']:
            cv.polylines(out,[(np.array(row['mat_line'])*display_scale).astype('int32')],False,OVERLAY_COLORS_BGR['mat'],2)
        if box is not None:
            cv.rectangle(out,point(box[:2]),point(box[2:]),OVERLAY_COLORS_BGR['person'],1)
        skeleton=((5,6),(5,7),(7,9),(6,8),(8,10),(5,11),(6,12),(11,12),(11,13),(13,15),(12,14),(14,16),(15,19),(19,17),(16,22),(22,20))
        for a,b in skeleton:
            if raw and visible[a] and visible[b]:
                cv.line(out,point(raw[a][:2]),point(raw[b][:2]),OVERLAY_COLORS_BGR['person'],2)
        for j,p in enumerate(raw):
            if visible[j]:
                cv.circle(out,point(p[:2]),2,OVERLAY_COLORS_BGR['left' if j in LEFT_JOINTS else 'right' if j in RIGHT_JOINTS else 'other'],-1)
        text=f"{row['state']}  L:{feet[0]} R:{feet[1]}  ID:{marker if marker is not None else '--'}"
        font=max(.4,out.shape[1]/1100)
        cv.putText(out,text,(10,30),cv.FONT_HERSHEY_SIMPLEX,font,(0,0,0),5,cv.LINE_AA)
        cv.putText(out,text,(10,30),cv.FONT_HERSHEY_SIMPLEX,font,(220,255,60),2,cv.LINE_AA)
        return out,row
