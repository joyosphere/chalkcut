"""Exercise local model setup and detector outputs without loading any weights."""
from base64 import urlsafe_b64encode
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
from runpy import run_path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio import engine
# Include admission tests in the tracked suite without changing CI.
from input_release_checks import InputReleaseChecks

try:
    import numpy as np
except ImportError:
    np = None
try:
    import onnx
except ImportError:
    onnx = None


class LocalModelTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.det = self.root / "det.onnx"
        self.pose = self.root / "pose.onnx"
        self.det.touch()
        self.pose.touch()
        self.rt = SimpleNamespace(YOLOX=Mock(), RTMPose=Mock())
        self.ort = SimpleNamespace(__version__="ort-v", SessionOptions=SimpleNamespace, InferenceSession=Mock())
        self.enter_patch(patch.object(sys, "path", [str(self.root), *sys.path]))
        modules = {"rtmlib": self.install_wrappers(self.root), "onnxruntime": self.ort,
                   "cv2": Mock(__version__="cv-v"), "numpy": Mock(__version__="np-v")}
        self.enter_patch(patch.dict(sys.modules, modules))
        self.enter_patch(patch.dict(os.environ, {
            "CHALKCUT_MODEL_DIR": str(self.root),
            "CHALKCUT_DETECTOR_MODEL": str(self.det),
            "CHALKCUT_POSE_MODEL": str(self.pose),
            "CHALKCUT_INFERENCE_THREADS": "3",
        }, clear=True))

    def install_wrappers(self, root):
        """A tiny distribution: real loaded files and wheel-style ownership records."""
        package = root / "rtmlib"
        package.mkdir(parents=True)
        dist = root / "rtmlib-0.0.99.dist-info"
        dist.mkdir()
        (dist / "METADATA").write_text("Name: rtmlib\nVersion: 0.0.99\n")
        records = []
        wrappers = SimpleNamespace()
        for name in ("YOLOX", "RTMPose"):
            source = package / (name + ".py")
            source.write_text(f"def {name}(*args, **kwargs):\n    return load(*args, **kwargs)\n")
            data = source.read_bytes()
            digest = urlsafe_b64encode(sha256(data).digest()).decode().rstrip("=")
            records.append(f"{source.relative_to(root)},sha256={digest},{len(data)}\n")
            namespace = run_path(str(source), {"load": getattr(self.rt, name)})
            setattr(wrappers, name, namespace[name])
        (dist / "RECORD").write_text("".join(records))
        return wrappers

    def enter_patch(self, patcher):
        patcher.start()
        self.addCleanup(patcher.stop)

    def pin(self):
        return {f"CHALKCUT_{role}_SHA256": sha256(path.read_bytes()).hexdigest()
                for role, path in (("DETECTOR", self.det), ("POSE", self.pose))}

    def fake_sessions(self):
        self.ort.InferenceSession.side_effect = self.session

    @staticmethod
    def session(model, **kw):
        s = Mock(model=model)
        s.get_inputs.return_value = [SimpleNamespace(name="x", shape=[1, 3, 256, 192], type="tensor(float)")]
        s.get_outputs.return_value = [SimpleNamespace(name="y", shape=["batch", None], type="tensor(int64)")]
        s.get_providers.return_value = ["TestExecutionProvider"]
        s.get_provider_options.return_value = {"TestExecutionProvider": {"mode": "fast"}}
        s.get_session_options.return_value = SimpleNamespace(intra_op_num_threads=7, inter_op_num_threads=4)
        return s

    def pinned_input(self):
        self.det.write_bytes(b"\x08\x08\x3a\x03\x12\x01A")
        self.pose.write_bytes(b"\x08\x08\x3a\x04\x12\x02BB")
        self.enter_patch(patch.dict(os.environ, self.pin()))
        self.fake_sessions()
        self.rt.YOLOX.side_effect = self.rt.RTMPose.side_effect = lambda *a, **kw: SimpleNamespace()

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_manifest_describes_final_sessions_not_requested_settings(self):
        self.pinned_input()
        det, pose = self.session(None), self.session(None)
        pose.get_outputs.return_value[0].name = "pose-y"
        pose.get_session_options.return_value.intra_op_num_threads = 5
        self.ort.InferenceSession.side_effect = [det, pose]
        field = engine.Engine()
        raw = getattr(field, "session_manifest", None)
        self.assertIsInstance(raw, bytes, "No pinned session manifest")
        manifest = json.loads(raw)
        self.assertEqual(manifest["schema"], "chalkcut.model-sessions.v1")
        self.assertEqual(manifest["versions"], {"python": platform.python_version(), "onnxruntime": "ort-v",
                         "rtmlib": "0.0.99", "opencv": "cv-v", "numpy": "np-v"})
        self.assertEqual(manifest["sessions"], [
            {"role": role, "sha256": sha256(path.read_bytes()).hexdigest(), "size": path.stat().st_size,
             "inputs": [{"name": "x", "shape": [1, 3, 256, 192], "type": "tensor(float)"}],
             "outputs": [{"name": output, "shape": ["batch", None], "type": "tensor(int64)"}],
             "providers": ["TestExecutionProvider"], "provider_options": {"TestExecutionProvider": {"mode": "fast"}},
             "intra_op_num_threads": intra, "inter_op_num_threads": 4}
            for role, path, output, intra in (("detector", self.det, "y", 7), ("pose", self.pose, "pose-y", 5))])
        self.assertEqual(raw, json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("ascii"))

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_only_wrappers_from_the_recorded_distribution_can_use_an_approved_pin(self):
        self.pinned_input()
        digest = engine.Engine().session_sha256
        moved = self.root / "relocated"
        other = self.install_wrappers(moved)
        with patch.dict(os.environ, CHALKCUT_SESSION_SHA256=digest):
            for name in ("YOLOX", "RTMPose"):
                with self.subTest(wrapper=name), patch.object(sys.modules["rtmlib"], name, getattr(other, name)):
                    with self.assertRaisesRegex(RuntimeError, "rtmlib"):
                        engine.Engine()
            with patch.object(sys, "path", [str(moved), *sys.path]), patch.dict(sys.modules, rtmlib=other):
                self.assertEqual(engine.Engine().session_sha256, digest)
                (moved / "rtmlib" / "RTMPose.py").write_text("# no longer the recorded source")
                with self.assertRaisesRegex(RuntimeError, "rtmlib"):
                    engine.Engine()
        with patch.dict(sys.modules, rtmlib=other), self.assertRaisesRegex(RuntimeError, "rtmlib"):
            engine.Engine()  # Model-only pins must not issue a misleading new manifest either.

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_unrecorded_installation_refuses_model_pins_but_not_regular_runs(self):
        self.pinned_input()
        dist = self.root / "rtmlib-0.0.99.dist-info"
        for metadata_file in ("METADATA", "RECORD"):
            path = dist / metadata_file
            original = path.read_bytes()
            path.unlink()
            with self.subTest(missing=metadata_file), self.assertRaisesRegex(RuntimeError, "rtmlib"):
                engine.Engine()
            path.write_bytes(original)
        for key in self.pin():
            del os.environ[key]
        with patch("importlib.metadata.distribution", side_effect=AssertionError("unexpected metadata lookup")):
            self.assertIsNone(engine.Engine().session_manifest)

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_identity_uses_ordered_ports_runtime_and_each_sessions_reported_settings(self):
        self.pinned_input()
        def pair():
            det, pose = self.session(None), self.session(None)
            det.get_inputs.return_value.append(SimpleNamespace(name="z", shape=[], type="tensor(bool)"))
            pose.get_outputs.return_value.append(SimpleNamespace(name="w", shape=[1], type="tensor(double)"))
            self.ort.InferenceSession.side_effect = [det, pose]
            return det, pose
        pair()
        first = engine.Engine()
        wanted = sha256(first.session_manifest).hexdigest()
        self.assertEqual(getattr(first, "session_sha256", None), wanted)
        changes = {
            "pose batch declaration": lambda d, p: p.get_inputs()[0].shape.__setitem__(0, "batch"),
            "input order": lambda d, p: d.get_inputs().reverse(),
            "output order": lambda d, p: p.get_outputs().reverse(),
            "dtype": lambda d, p: setattr(d.get_inputs()[0], "type", "tensor(uint8)"),
            "shape": lambda d, p: setattr(d.get_inputs()[1], "shape", ["n"]),
            "name": lambda d, p: setattr(p.get_outputs()[0], "name", "points"),
            "providers": lambda d, p: d.get_providers().append("OtherProvider"),
            "provider options": lambda d, p: p.get_provider_options()["TestExecutionProvider"].clear(),
            "detector threads": lambda d, p: setattr(d.get_session_options(), "intra_op_num_threads", 8),
            "pose threads": lambda d, p: setattr(p.get_session_options(), "inter_op_num_threads", 2),
            "runtime": lambda d, p: setattr(self.ort, "__version__", "another-version"),
        }
        for name, change in changes.items():
            with self.subTest(change=name), patch.object(self.ort, "__version__", "ort-v"):
                det, pose = pair()
                change(det, pose)
                self.assertNotEqual(engine.Engine().session_sha256, wanted)
                self.ort.InferenceSession.side_effect = [det, pose]
                with patch.dict(os.environ, CHALKCUT_SESSION_SHA256=wanted):
                    with self.assertRaisesRegex(RuntimeError, "CHALKCUT_SESSION_SHA256"):
                        engine.Engine()

    def test_expected_session_digest_cannot_enable_unverified_models(self):
        self.fake_sessions()
        field = engine.Engine()
        self.assertIsNone(field.session_manifest)
        self.assertIsNone(field.session_sha256)
        self.ort.InferenceSession.reset_mock()
        with patch.dict(os.environ, CHALKCUT_SESSION_SHA256="a"*64):
            with self.assertRaisesRegex(RuntimeError, "CHALKCUT_SESSION_SHA256"):
                engine.Engine()
        self.ort.InferenceSession.assert_not_called()

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_expected_digest_checked_during_construction(self):
        self.pinned_input()
        digest = engine.Engine().session_sha256
        with patch.dict(os.environ, CHALKCUT_SESSION_SHA256=digest.upper()):
            self.assertEqual(engine.Engine().session_sha256, digest)
        for invalid in ("", "not hex", digest[:-1], "0"*64):
            with self.subTest(invalid=invalid), patch.dict(os.environ, CHALKCUT_SESSION_SHA256=invalid):
                with self.assertRaisesRegex(RuntimeError, "CHALKCUT_SESSION_SHA256"):
                    engine.Engine()

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_new_input_and_mutable_session_metadata_cannot_rewrite_first_snapshot(self):
        self.pinned_input()
        first = engine.Engine()
        snapshot, digest = first.session_manifest, first.session_sha256
        first.pose.session.get_outputs()[0].shape.append("later")
        first.detector.session.get_provider_options().clear()
        self.ort.__version__ = "next-input"
        second = engine.Engine()
        self.assertNotEqual(second.session_sha256, digest)
        self.assertIsNot(first.detector.session, second.detector.session)
        self.assertIsNot(first.pose.session, second.pose.session)
        for key in ("session_manifest", "session_sha256"):
            with self.subTest(key=key), self.assertRaises(AttributeError):
                setattr(first, key, None)
        self.assertEqual((first.session_manifest, first.session_sha256), (snapshot, digest))

    def test_pin_requires_two_valid_hashes_before_loading(self):
        self.fake_sessions()
        for key in self.pin():
            for invalid in (None, "", "a"*63, "z"*64):
                pins = self.pin()
                if invalid is None:
                    del pins[key]
                else:
                    pins[key] = invalid
                with self.subTest(key=key, invalid=invalid), patch.dict(os.environ, pins):
                    with self.assertRaisesRegex(RuntimeError, "SHA256"):
                        engine.Engine()
                    self.rt.YOLOX.assert_not_called()
                    self.ort.InferenceSession.assert_not_called()

    def test_pinned_role_rejects_missing_or_changed_byte_before_loading(self):
        self.fake_sessions()
        for path in (self.det, self.pose):
            path.write_bytes(b"A")
            with patch.dict(os.environ, self.pin()):
                for new in (None, b"B"):
                    with self.subTest(path=path.name, new=new):
                        for loader in (self.rt.YOLOX, self.rt.RTMPose, self.ort.InferenceSession):
                            loader.reset_mock()
                        if new is None:
                            path.unlink()
                        else:
                            path.write_bytes(new)
                        with self.assertRaisesRegex(RuntimeError, "Missing|SHA256"):
                            engine.Engine()
                        self.rt.YOLOX.assert_not_called()
                        self.rt.RTMPose.assert_not_called()
                        self.ort.InferenceSession.assert_not_called()

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_verified_bytes_reach_both_loaders_after_original_paths_change(self):
        self.fake_sessions()
        # Tiny serialized ModelProto with a named graph; inference is a test double.
        a, b = b"\x08\x08\x3a\x03\x12\x01A", b"\x08\x08\x3a\x03\x12\x01B"
        self.det.write_bytes(a)
        self.pose.write_bytes(b)
        pins = self.pin()
        copied = []
        def wrapper(path, **kw):
            copied.append(Path(path))
            return SimpleNamespace(content=Path(path).read_bytes(), size=kw["model_input_size"])
        self.rt.YOLOX.side_effect = self.rt.RTMPose.side_effect = wrapper
        original = Path.read_bytes
        def swap(path):
            content = original(path)
            if path in (self.det, self.pose):
                path.write_bytes(b"changed")
            return content
        with patch.dict(os.environ, pins), patch.object(Path, "read_bytes", swap):
            first = engine.Engine()
        for tool, expected in ((first.detector, a), (first.pose, b)):
            self.assertEqual(tool.session.model, expected)
            self.assertEqual(tool.content, expected)
        self.assertTrue(all(not path.exists() for path in copied))
        self.assertEqual((first.detector.size, first.pose.size), ((416, 416), (192, 256)))
        self.assertEqual(first.model_sha256, tuple(pins.values()))
        # Repeat with renamed files, then change the approved pair for the next input.
        moved = self.root / "moved"
        moved.mkdir()
        self.det, self.pose = moved/"renamed-d.onnx", moved/"renamed-p.onnx"
        self.det.write_bytes(a)
        self.pose.write_bytes(b)
        with patch.dict(os.environ, CHALKCUT_DETECTOR_MODEL=str(self.det), CHALKCUT_POSE_MODEL=str(self.pose)):
            with patch.dict(os.environ, pins):
                renamed = engine.Engine()
                self.assertEqual(renamed.model_sha256, first.model_sha256)
                self.assertEqual(renamed.session_sha256, first.session_sha256)
            self.det.write_bytes(b)
            self.pose.write_bytes(a)
            with patch.dict(os.environ, self.pin()):
                second = engine.Engine()
                with patch.dict(os.environ, CHALKCUT_SESSION_SHA256=first.session_sha256):
                    with self.assertRaisesRegex(RuntimeError, "CHALKCUT_SESSION_SHA256"):
                        engine.Engine()
            self.assertIsNone(getattr(engine.Engine(), "model_sha256", False))
        self.assertEqual(second.model_sha256, first.model_sha256[::-1])
        self.assertNotEqual(second.session_sha256, first.session_sha256)
        self.assertEqual((first.detector.session.model, first.pose.session.model), (a, b))
        self.assertIsNot(first.decision, second.decision)

    def test_missing_parser_stops_only_pinned_mode(self):
        self.fake_sessions()
        with patch.dict(sys.modules, {"onnx": None}):
            with patch.dict(os.environ, self.pin()), self.assertRaisesRegex(RuntimeError, "onnx"):
                engine.Engine()
            self.ort.InferenceSession.assert_not_called()
            self.assertIsNone(engine.Engine().model_sha256)

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_external_tensor_rejected_even_with_matching_hash_and_sidecar(self):
        self.fake_sessions()
        (self.root/"side").write_bytes(b"\0"*4)
        for nested in (False, True):
            message = onnx.ModelProto(ir_version=8)
            graph = message.graph.node.add().attribute.add().g if nested else message.graph
            tensor = graph.initializer.add(data_location=onnx.TensorProto.EXTERNAL)
            tensor.external_data.add(key="location", value="side")
            for path in (self.det, self.pose):
                self.det.write_bytes(b"\x08\x08\x3a\x03\x12\x01g")
                self.pose.write_bytes(self.det.read_bytes())
                path.write_bytes(message.SerializeToString())
                with self.subTest(path=path.name, nested=nested), patch.dict(os.environ, self.pin()):
                    with self.assertRaisesRegex(RuntimeError, "external"):
                        engine.Engine()
                    self.rt.YOLOX.assert_not_called()
                    self.ort.InferenceSession.assert_not_called()

    @unittest.skipUnless(onnx, "requires the optional ONNX parser")
    def test_invalid_approved_protobuf_never_reaches_a_loader(self):
        self.fake_sessions()
        self.pose.write_bytes(b"\x08\x08\x3a\x03\x12\x01g")
        for blob in (b"\xff", b"", b"\x08\x08\x12\x04ORTM\x3a\x00"):
            self.det.write_bytes(blob)
            with self.subTest(blob=blob), patch.dict(os.environ, self.pin()):
                with self.assertRaisesRegex(RuntimeError, "ONNX"):
                    engine.Engine()
                self.ort.InferenceSession.assert_not_called()

    def test_missing_override_rejects_available_fallback_before_loading(self):
        for key, fallback in (("CHALKCUT_DETECTOR_MODEL", "20230928/model.onnx"),
                              ("CHALKCUT_POSE_MODEL", "challenger/end2end.onnx")):
            with self.subTest(key=key), patch.dict(os.environ, {key: str(self.root / "absent.onnx")}):
                candidate = self.root / fallback
                candidate.parent.mkdir()
                candidate.touch()
                self.assertTrue(hasattr(engine, "Engine"), "No local model initializer")
                with self.assertRaisesRegex(RuntimeError, key):
                    engine.Engine()
                self.rt.YOLOX.assert_not_called()
                self.rt.RTMPose.assert_not_called()
                self.ort.InferenceSession.assert_not_called()

    def test_both_local_models_use_bounded_cpu_sessions(self):
        for pose_name, input_hw, expected_wh, threads, limit in (
                ("renamed.onnx", (256, 192), (192, 256), "3", 3),
                ("renamed.onnx", (384, 288), (288, 384), "3", 3),
                ("baseline.onnx", (384, 288), (288, 384), "3", 3),
                ("challenger.onnx", (256, 192), (192, 256), "0", 1)):
            pose = self.root / pose_name
            pose.touch()
            with self.subTest(pose=pose_name, input_hw=input_hw), patch.dict(os.environ, {
                    "CHALKCUT_POSE_MODEL": str(pose), "CHALKCUT_INFERENCE_THREADS": threads}):
                pose_session = Mock()
                pose_session.get_inputs.return_value = [SimpleNamespace(shape=[1, 3, *input_hw])]
                sessions = [object(), pose_session]
                self.ort.InferenceSession.reset_mock()
                self.ort.InferenceSession.side_effect = sessions
                self.assertTrue(hasattr(engine, "Engine"), "No configurable CPU model initializer")
                field = engine.Engine()
                self.rt.YOLOX.assert_called_with(str(self.det), model_input_size=(416, 416), score_thr=.4,
                                                 backend="onnxruntime", device="cpu")
                self.rt.RTMPose.assert_called_with(str(pose), model_input_size=expected_wh,
                                                   backend="onnxruntime", device="cpu")
                calls = self.ort.InferenceSession.call_args_list
                self.assertEqual([c.args for c in calls], [(str(self.det),), (str(pose),)])
                for c in calls:
                    self.assertEqual(c.kwargs["providers"], ["CPUExecutionProvider"])
                    options = c.kwargs["sess_options"]
                    self.assertEqual((options.intra_op_num_threads, options.inter_op_num_threads), (limit, 1))
                self.assertIs(field.detector.session, sessions[0])
                self.assertIs(field.pose.session, sessions[1])

    def test_symbolic_batch_uses_single_image_resolution_without_rewriting_session(self):
        for h, w in ((256, 192), (384, 288)):
            with self.subTest(hw=(h, w)):
                session = self.session(None)
                session.get_inputs()[0].shape = ["batch", 3, h, w]
                self.ort.InferenceSession.side_effect = [object(), session]
                field = engine.Engine()
                self.rt.RTMPose.assert_called_with(str(self.pose), model_input_size=(w, h),
                                                   backend="onnxruntime", device="cpu")
                self.assertIs(field.pose.session, session)
                self.assertEqual(session.get_inputs()[0].shape, ["batch", 3, h, w])

    def test_rejects_ambiguous_or_unsupported_pose_input_before_preprocessing(self):
        for shapes in ([], [[1, 3, 256, 192]] * 2, [None], [[3, 256, 192]],
                       [[1, 256, 192, 3]], [[1, 1, 256, 192]], [[2, 3, 256, 192]],
                       [[None, 3, 256, 192]], [["", 3, 256, 192]], [["height", 3, 256, 192]],
                       [["batch", 3, "height", 192]], [["batch", 3, 256, None]],
                       [["batch", True, 256, 192]], [["batch", 3, 256, 192.0]],
                       [[True, 3, 256, 192]], [[1, 3, 256, 192.0]],
                       [[1, 3, "height", 192]], [[1, 3, 256, None]],
                       [[1, 3, 192, 256]], [[1, 3, 512, 512]]):
            with self.subTest(shapes=shapes):
                session = Mock()
                session.get_inputs.return_value = [SimpleNamespace(shape=s) for s in shapes]
                self.ort.InferenceSession.side_effect = [object(), session]
                self.rt.RTMPose.reset_mock()
                with self.assertRaisesRegex(RuntimeError, "pose input"):
                    engine.Engine()
                self.rt.RTMPose.assert_not_called()


class DetectorInputTests(unittest.TestCase):
    def test_iou_measures_intersection_over_union(self):
        self.assertTrue(hasattr(getattr(engine, "Engine", None), "iou"), "No box overlap measure")
        iou = engine.Engine.iou
        self.assertAlmostEqual(iou((0, 0, 4, 4), (2, 2, 6, 6)), 1 / 7)
        self.assertEqual(iou((0, 0, 4, 4), (4, 4, 6, 6)), 0)
        self.assertEqual(iou((2, 2, 2, 2), (2, 2, 2, 2)), 0)

    def detect(self, output, nms):
        self.assertTrue(hasattr(getattr(engine, "Engine", None), "detect"), "No detector output decoding")
        field = engine.Engine.__new__(engine.Engine)
        field.np = np
        field.detector = Mock()
        frame, image = object(), object()
        field.detector.preprocess.return_value = (image, .5)
        field.detector.inference.return_value = [output]
        module = SimpleNamespace(multiclass_nms=nms)
        with patch.dict(sys.modules, {"rtmlib.tools.object_detection.post_processings": module}):
            boxes = field.detect(frame)
        field.detector.preprocess.assert_called_once_with(frame)
        field.detector.inference.assert_called_once_with(image)
        return boxes

    @unittest.skipIf(np is None, "raw detector tensor requires NumPy")
    def test_raw_grid_rescales_boxes_and_keeps_only_person_class(self):
        cells = 52**2 + 26**2 + 13**2
        output = np.zeros((1, cells, 7))
        cell = 52**2 + 26 + 2  # First stride-16 map, x=2, y=1.
        output[0, cell] = [.5, .25, np.log(2), 0, .8, .75, .25]

        def nms(boxes, scores, nms_thr, score_thr):
            np.testing.assert_allclose(boxes[cell], [48, 24, 112, 56])
            np.testing.assert_allclose(scores[cell], [.6, .2])
            self.assertEqual((nms_thr, score_thr), (.45, .4))
            return np.array([[0, 0, 8, 8, .99, 1], [*boxes[cell], .6, 0]]), None

        self.assertEqual(self.detect(output, nms), [[48, 24, 112, 56]])
        self.assertEqual(self.detect(output, lambda *a, **kw: (None, None)), [])

    @unittest.skipIf(np is None, "five-column detector tensor requires NumPy")
    def test_five_columns_threshold_is_inclusive_in_source_coordinates(self):
        output = np.array([[[10, 20, 30, 40, .4], [1, 2, 3, 4, .399]]])
        nms = Mock()
        self.assertEqual(self.detect(output, nms), [[20, 40, 60, 80]])
        nms.assert_not_called()
