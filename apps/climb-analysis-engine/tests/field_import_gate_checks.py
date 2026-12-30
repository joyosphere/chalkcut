"""Production Field entry point; synthetic media and a disposable Library only."""
from contextlib import ExitStack
from io import BytesIO
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock, patch


class FieldImportGateChecks:
    def test_field_import_denied_with_keepalive_and_no_job(self):
        self.boot("begin_upload")
        wire = (b"POST /api/import HTTP/1.1\r\nHost: localhost:8746\r\n"
                b"Content-Type: video/mp4\r\nContent-Length: 7\r\n"
                b"X-Filename: synthetic.mp4\r\n\r\nfixture")
        output = BytesIO()
        transport = SimpleNamespace(makefile=lambda *_: BytesIO(wire), sendall=output.write,
                                    settimeout=lambda _: None)
        handler = self.handler(transport, ("127.0.0.1", 1), SimpleNamespace(server_port=8746, studio=self.svc))
        headers, _, body = output.getvalue().partition(b"\r\n\r\n")
        self.assertEqual(headers.split()[1], b"403")
        self.assertIn(b"Connection: close", headers)
        self.assertTrue(handler.close_connection)
        self.assertEqual(body, b'{"error":"File import is disabled in Field Console."}')
        self.assertEqual(self.request("/api/status")["imports"], [])
        self.assertEqual(self.request("/api/import", 403, b"", "invalid"), {"error": "File import is disabled in Field Console."})
        self.assertEqual(self.request("/api/import", 403, b"", extra="Origin: https://other.invalid\r\n"),
                         {"error": "Local origin required."})

    def test_field_import_never_reads_reserves_or_writes(self):
        from test_field_live_ownership import write_probe
        self.boot("begin_upload")
        lib, reads, writes = self.svc.lib, [], []
        class Body(BytesIO):
            def read(self, size=-1):
                reads.append(size)
                return super().read(size)
        with ExitStack() as stack:
            from studio import server
            mkdir = stack.enter_context(patch.object(Path, "mkdir", autospec=True, side_effect=Path.mkdir))
            selector = stack.enter_context(patch.object(self.svc, "_admit_input", Mock()))
            stack.enter_context(patch.dict(write_probe(), {lib.root: writes}))
            counters = {name: stack.enter_context(patch.object(obj, name, wraps=getattr(obj, name)))
                        for obj, name in [(self.svc, "reserve_import"), (lib, "staging"),
                                          (self.svc, "begin_upload"), (self.svc, "submit_import"),
                                          (self.svc._inbox, "put"), (lib, "publish"),
                                          (server.shutil, "disk_usage")]}
            self.dispatch("/api/import", b"fixture", "video/mp4", "X-Filename: synthetic.mp4\r\n",
                          Body, BytesIO().write)
            for name, spy in {**counters, "file": self.open_file, "engine": self.engine, "selector": selector}.items():
                with self.subTest(name=name):
                    self.assertEqual(spy.call_count, 0, name)
            directories = [call.args[0] for call in mkdir.call_args_list if call.args[0].is_relative_to(lib.root)]
            for effect, observed in (("mkdir", directories), ("write-open", writes), ("body.read", reads)):
                with self.subTest(effect=effect):
                    self.assertEqual(observed, [])

    def test_field_import_retries_preserve_catalog_and_assets(self):
        from field_service_checks import WAIT
        from test_field_live_ownership import files
        self.boot("begin_upload")
        lib = self.svc.lib
        jid, path, writer = self.svc.begin_upload("prior.mp4")
        with writer:
            writer.write(b"synthetic prior")
        cleaned = Event()
        discard_stage = lib.discard_import_stage

        def track_cleanup(target):
            discard_stage(target)
            if target == path.parent and not target.exists():
                cleaned.set()

        # A terminal status is published before the importer removes its upload.
        with patch.object(lib, "discard_import_stage", track_cleanup):
            self.svc.submit_import(jid, path)
            self.wait_for_terminal(jid)
            self.assertTrue(cleaned.wait(WAIT), "seed import did not finish cleaning up its upload")
        self.assertEqual(list(lib.scratch.iterdir()) + list(lib.pending.iterdir()), [])
        prior = self.request("/api/status")
        self.assertCountEqual([r["kind"] for r in prior["clips"]], ["source-review", "clip"])
        before = files(lib.root)
        for _ in range(2):
            self.request("/api/import", 403, b"fixture", "video/mp4", "X-Filename: retry.mp4\r\n")
            self.assertEqual(self.request("/api/status"), prior)
            self.assertEqual(files(lib.root), before)
            self.assertEqual(list(lib.scratch.iterdir()) + list(lib.pending.iterdir()), [])
        self.shutdown()
        reopened = type(lib)(lib.root, existing=True)
        self.addCleanup(reopened.close)
        self.assertEqual(reopened.catalog(), prior["clips"])
        self.assertEqual(files(reopened.root), before)
