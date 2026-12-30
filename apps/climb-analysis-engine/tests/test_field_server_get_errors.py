"""Exercise the local HTTP handler without importing or starting Field Studio."""
from email.parser import BytesHeaderParser
from io import BytesIO
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


SERVER = Path(__file__).resolve().parents[1] / "studio/server.py"
ASSET = "/media/" + "1" * 32 + "/clean.mp4"
NOT_FOUND = b'{"error":"Not found."}'


class FieldGetTests(unittest.TestCase):
    def setUp(self):
        self.media = SimpleNamespace(cameras=lambda: [])
        with patch.dict(sys.modules, {
            "studio": SimpleNamespace(media=self.media),
            "studio.library": SimpleNamespace(Library=None),
            "studio.service": SimpleNamespace(Studio=None, RESERVE=0),
        }):
            self.handler = runpy.run_path(str(SERVER), run_name="studio.server")["Handler"]
        self.asset = Mock(return_value=None)
        self.server = SimpleNamespace(server_port=8746, studio=SimpleNamespace(lib=SimpleNamespace(asset=self.asset)))

    def request(self, method, path=ASSET, *, extra="", send=None):
        wire = f"{method} {path} HTTP/1.1\r\nHost: localhost:8746\r\n{extra}\r\n".encode()
        output = BytesIO()
        transport = SimpleNamespace(makefile=lambda *_: BytesIO(wire), sendall=send or output.write)
        self.handler(transport, ("127.0.0.1", 1), self.server)
        head, _, body = output.getvalue().partition(b"\r\n\r\n")
        status, _, fields = head.partition(b"\r\n")
        return status, BytesHeaderParser().parsebytes(fields), body

    def assert_not_found(self, method, path=ASSET):
        status, headers, body = self.request(method, path)
        self.assertEqual(status, b"HTTP/1.1 404 Not Found")
        self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(headers["Content-Length"], str(len(NOT_FOUND)))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(body, NOT_FOUND if method == "GET" else b"")

    def test_media_lookup_errors_match_missing_asset(self):
        for method in ("GET", "HEAD"):
            for error in (None, ValueError("unavailable asset"), FileNotFoundError("removed asset")):
                with self.subTest(method=method, error=error):
                    self.asset.side_effect = error
                    self.assert_not_found(method)

    def test_static_lookup_errors_return_not_found(self):
        for error in (ValueError("unavailable path"), FileNotFoundError("missing path")):
            with patch.object(Path, "resolve", side_effect=error):
                for method in ("GET", "HEAD"):
                    with self.subTest(method=method, error=error):
                        self.assert_not_found(method, "/static/app.css")

    def test_file_removed_before_open_returns_not_found(self):
        self.asset.return_value = SimpleNamespace(is_file=lambda: True, open=Mock(side_effect=FileNotFoundError))
        for method in ("GET", "HEAD"):
            with self.subTest(method=method):
                self.assert_not_found(method)

    def test_available_media_keeps_full_and_range_responses(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "clean.mp4"
            path.write_bytes(b"abcdef")
            self.asset.return_value = path
            for method in ("GET", "HEAD"):
                for extra, status, content_range, data in (
                    ("", b"HTTP/1.1 200 OK", None, b"abcdef"),
                    ("Range: bytes=1-3\r\n", b"HTTP/1.1 206 Partial Content", "bytes 1-3/6", b"bcd"),
                ):
                    with self.subTest(method=method, range=content_range):
                        line, headers, body = self.request(method, extra=extra)
                        self.assertEqual(line, status)
                        self.assertEqual(headers["Content-Range"], content_range)
                        self.assertEqual(headers["Accept-Ranges"], "bytes")
                        self.assertEqual(headers["Content-Type"], "video/mp4")
                        self.assertEqual(headers["Content-Length"], str(len(data)))
                        self.assertEqual(body, data if method == "GET" else b"")

    def test_resolver_programming_error_is_not_not_found(self):
        self.asset.side_effect = TypeError("bad lookup implementation")
        send = Mock()
        with self.assertRaises(TypeError):
            self.request("GET", send=send)
        send.assert_not_called()

    def test_failed_transfer_never_starts_a_second_response(self):
        # A regular file exercises _file's streaming path without any media codec.
        self.asset.return_value = SERVER
        for path in (ASSET, "/api/cameras"):
            for error in (BrokenPipeError(), ConnectionResetError(), FileNotFoundError()):
                with self.subTest(path=path, error=error):
                    send = Mock(side_effect=[None, error, None, None])
                    self.request("GET", path, send=send)
                    self.assertEqual(send.call_count, 2)
                    self.assertTrue(send.call_args_list[0].args[0].startswith(b"HTTP/1.1 200 OK\r\n"))
