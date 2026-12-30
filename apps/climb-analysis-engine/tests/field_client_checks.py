"""Verify the shipped client without the source archive, a service, or a socket."""
from email.parser import BytesHeaderParser
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import runpy
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_field_shell_source import FieldShell

STUDIO = Path(__file__).resolve().parents[1] / "studio"
APP = STUDIO / "static/app.js"
# Sealed app.js at 8b30089fbd2349da60cbbf02ace5850246b03d40 (34481 bytes):
# f7c3e3190455daa96fa6e3f8173da5606b9606b879fb4ec628b0dc63107c4321
REPAIRED_CLIENT_DIGEST = "5179f93b77b748028346c37790bdaddaa8ff309ea33c9ccdfd4ec2a30bfd1f75"


class FieldClientTests(unittest.TestCase):
    def test_repaired_client_bytes(self):
        digest = sha256(APP.read_bytes()).hexdigest() if APP.is_file() else None
        self.assertEqual(digest, REPAIRED_CLIENT_DIGEST)

    def test_shell_loads_timeline_then_client(self):
        shell = FieldShell()
        shell.feed((APP.parent / "index.html").read_text(encoding="utf-8"))
        scripts = [node.attrs for node in shell.elements if node.tag == "script"]
        self.assertEqual([s["src"] for s in scripts], ["/static/review-timeline.js", "/static/app.js"])
        for script in scripts:
            self.assertIn("defer", script)
            self.assertNotIn("async", script)
            self.assertTrue((STUDIO / script["src"].lstrip("/")).is_file(), script["src"])

    def test_static_client_get_and_head(self):
        with patch.dict(sys.modules, {
            "studio": SimpleNamespace(media=None),
            "studio.library": SimpleNamespace(Library=None),
            "studio.service": SimpleNamespace(Studio=None, RESERVE=0),
        }):
            handler = runpy.run_path(str(STUDIO / "server.py"), run_name="studio.server")["Handler"]
        for method in ("GET", "HEAD"):
            with self.subTest(method=method):
                wire = f"{method} /static/app.js HTTP/1.1\r\nHost: localhost:8746\r\n\r\n".encode()
                output = BytesIO()
                transport = SimpleNamespace(makefile=lambda *_: BytesIO(wire), sendall=output.write)
                handler(transport, ("127.0.0.1", 1), SimpleNamespace(server_port=8746, studio=None))
                head, _, body = output.getvalue().partition(b"\r\n\r\n")
                status, _, fields = head.partition(b"\r\n")
                self.assertEqual(status, b"HTTP/1.1 200 OK")
                headers = BytesHeaderParser().parsebytes(fields)
                self.assertIn(headers["Content-Type"], ("text/javascript", "application/javascript"))
                self.assertEqual(headers["Content-Length"], "35912")
                if method == "GET":
                    self.assertEqual(sha256(body).hexdigest(), REPAIRED_CLIENT_DIGEST)
                else:
                    self.assertEqual(body, b"")

    def test_offline_boot_preview_review_and_reconnect(self):
        fixture = Path(__file__).with_name("field_client_fixture.cjs")
        result = subprocess.run(["node", fixture, APP], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
