from hashlib import sha256
from io import BytesIO
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from field_service_checks import ServiceChecks
from field_import_clock_checks import ImportClockChecks
from field_import_gate_checks import FieldImportGateChecks

SERVER = Path(__file__).resolve().parents[1] / "studio/server.py"
# Sealed source at 7d759ad667f2ffd7ad47a5254a0942d77b294f4a:
# b239c7872edadcc8857bd8fe23cc5eee1193832e2d9de1cab4edcd17e0a2ec17
# EB2r repair at 53df25ade5dfa8fb67fecd7e8eaa6d9dbc89ae61:
# 68bb3bd34f60d8c1b7b0870b7514208c4b19ac1c39dc20de7c130efaa5c9149f
# EB2w round 1 at 5c188e6:
# 8f18a988bcba60fc57ff988031bd1331131b1766271ca99511667c1cbd63a2ca
# Before EF1: 4406b5c031d285f3e92a66435433f84b7afdee5422b9d76a772eec8f274414f2
REPAIRED_SERVER_DIGEST = "6dce0826957a4266ac1b70be04f59246ccd2d40011da915253348f995c959c22"


class FieldServerTests(FieldImportGateChecks, ImportClockChecks, ServiceChecks, unittest.TestCase):
    def test_repaired_server_bytes(self):
        actual = sha256(SERVER.read_bytes()).hexdigest() if SERVER.is_file() else None
        self.assertEqual(actual, REPAIRED_SERVER_DIGEST)

    def test_status_is_only_served_to_local_requests(self):
        self.assertTrue(SERVER.is_file(), "the local status handler must be available")
        with patch.dict(sys.modules, {
            "studio": SimpleNamespace(media=SimpleNamespace()),
            "studio.library": SimpleNamespace(Library=None),
            "studio.service": SimpleNamespace(RESERVE=0, Studio=None),
        }):
            handler = runpy.run_path(str(SERVER), run_name="studio.server")["Handler"]

        # BytesIO replaces the transport; only the status method is provided.
        port = 8746
        host = f"localhost:{port}"
        studio = SimpleNamespace(snapshot=lambda: {"synthetic": True})
        server = SimpleNamespace(server_port=port, studio=studio)
        cases = (
            (host, f"Origin: http://{host}\r\n", 200),
            (f"127.0.0.1:{port}", "", 200),
            (f"other.invalid:{port}", "", 403),
            (host, "Origin: https://other.invalid\r\n", 403),
            (host, "Sec-Fetch-Site: cross-site\r\n", 403),
        )
        for address, header, status in cases:
            with self.subTest(host=address, header=header):
                wire = f"GET /api/status HTTP/1.1\r\nHost: {address}\r\n{header}\r\n".encode()
                output = BytesIO()
                transport = SimpleNamespace(makefile=lambda *_: BytesIO(wire), sendall=output.write)
                handler(transport, ("127.0.0.1", 1), server)
                headers, _, body = output.getvalue().partition(b"\r\n\r\n")
                self.assertEqual(headers.split()[1:2], [str(status).encode()])
                self.assertEqual(body, b'{"synthetic":true}' if status == 200 else b'{"error":"Local origin required."}')
