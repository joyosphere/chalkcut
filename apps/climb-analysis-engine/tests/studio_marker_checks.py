import hashlib
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, sentinel

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
from studio.stickers import printed_sticker_detector, valid_sticker_ids

# SHA-256 of members from verified source snapshot
# d832088dc499d89d3ad6821456a1d444fa2997d77344a1de0d677411c84075b8.
MEMBER_DIGESTS = {
    "studio/__init__.py": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "studio/stickers.py": "51491e6c11867ac6158e959265a7ece9a8b84eeb89971fc6d3c581240c54135a",
}


class PrintedStickerTests(unittest.TestCase):
    def test_sealed_source_bytes(self):
        for name, digest in MEMBER_DIGESTS.items():
            with self.subTest(member=name):
                path = ENGINE / name
                self.assertTrue(path.is_file(), name)
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), digest)

    def test_printed_dictionary_and_detector_factories(self):
        aruco = SimpleNamespace(
            DICT_4X4_50=sentinel.printed_family,
            getPredefinedDictionary=Mock(return_value=sentinel.dictionary),
            DetectorParameters=Mock(return_value=sentinel.parameters),
            ArucoDetector=Mock(return_value=sentinel.detector),
        )
        detector = printed_sticker_detector(SimpleNamespace(aruco=aruco))
        aruco.getPredefinedDictionary.assert_called_once_with(sentinel.printed_family)
        aruco.DetectorParameters.assert_called_once_with()
        aruco.ArucoDetector.assert_called_once_with(sentinel.dictionary, sentinel.parameters)
        self.assertIs(detector, sentinel.detector)

    def test_missing_detector_api(self):
        for cv in (SimpleNamespace(), SimpleNamespace(aruco=SimpleNamespace())):
            with self.subTest(cv=cv):
                with self.assertRaises(RuntimeError) as error:
                    printed_sticker_detector(cv)
                self.assertEqual(str(error.exception), "OpenCV with ArUco marker detection is required.")

    def test_sticker_id_lists(self):
        for case, ids, expected in (
            ("empty", [], True),
            ("unsorted bounds", [49, 0], True),
            ("all 50", list(range(50)), True),
            ("duplicate", [12, 12], False),
            ("string", ["12"], False),
            ("float", [1.0], False),
            ("bool", [True], False),
            ("negative", [-1], False),
            ("past last", [50], False),
            ("51 entries", list(range(50)) + [0], False),
            ("not a list", (12,), False),
        ):
            with self.subTest(case=case):
                self.assertIs(valid_sticker_ids(ids), expected)
