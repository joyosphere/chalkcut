"""Check the built ESP32-S3 partition table and the exact set of flash writes."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0, str(Path(os.environ["IDF_PATH"]) / "components/partition_table"))
from gen_esp32part import PartitionTable

build = Path(sys.argv.pop())
station = "--station" in sys.argv
if station:
    sys.argv.remove("--station")
boot_tap = "--boot-tap" in sys.argv
if boot_tap:
    sys.argv.remove("--boot-tap")
response = "--response" in sys.argv
if response:
    sys.argv.remove("--response")
    mm = sys.argv.pop()
args = json.loads((build / "flasher_args.json").read_text())


class Common:
    def test_certificate_dates(self):
        self.assertTrue("CONFIG_MBEDTLS_HAVE_TIME_DATE=y" in (build / "sdkconfig").read_text().splitlines())

    def test_flash_size(self):
        self.assertEqual(args["flash_settings"]["flash_size"], "8MB")

    def test_preserve_original_app_and_data(self):
        table = PartitionTable.from_binary((build / "partition_table/partition-table.bin").read_bytes())
        self.assertEqual([(p.name, p.type, p.subtype, p.offset, p.size) for p in table], [
            ("factory", 0, 0, 0x110000, 0x100000),
            ("nvs", 1, 2, 0x210000, 0x6000),
        ])


class Station:
    def test_boot_tap_opt_in(self):
        app = (build / args["flash_files"]["0x110000"]).read_bytes()
        self.assertEqual(b"CHALKCUT_TAP" in app, boot_tap)

    def test_inputs(self):
        app = (build / args["flash_files"]["0x110000"]).read_bytes()
        cache = (build / "CMakeCache.txt").read_text().splitlines()
        source = next(line.split("=", 1)[1] for line in cache if line.startswith("STATION_CA:"))
        pem = subprocess.check_output(["openssl", "x509", "-in", source])
        self.assertTrue(pem + b"\0" in app)
        self.assertTrue(b"trial-6x6" in app)
        self.assertFalse(b"01a2b378-bb04-7072-91df-cfcf6d1aa32c" in app)

    def test_quiet(self):
        config = (build / "sdkconfig").read_text().splitlines()
        self.assertTrue("CONFIG_ESP_CONSOLE_UART_BAUDRATE=9600" in config)
        self.assertTrue("CONFIG_LOG_DEFAULT_LEVEL_NONE=y" in config)
        self.assertFalse("CONFIG_ESP_WIFI_DEBUG_PRINT=y" in config)


class Label:
    def test_embedded_job(self):
        app = (build / args["flash_files"]["0x110000"]).read_bytes()
        fields = (build / "label.h").read_text().splitlines()
        self.assertEqual(len(fields), 3)
        for field in fields:
            self.assertTrue(json.loads(field.split(" ", 2)[2]).encode() + b"\0" in app, field.split()[1])
        self.assertTrue((json.loads(fields[0].split(" ", 2)[2]) + " ZD421 ready").encode() in app)
        self.assertFalse(b"01a2a750-7b88-7483-8d57-ace17abaea4a" in app)

    def test_job_response(self):
        job, key, label = [json.loads(line.split(" ", 2)[2]) for line in (build / "label.h").read_text().splitlines()]
        if response:
            ids = {"72": "01a2b378-bb03-7ec1-9a89-9f9915c63bda", "76": "01a2b378-bb04-7072-91df-cfcf6d1aa32c"}
            with self.subTest("identity"):
                if mm == "refill76":
                    self.assertEqual((job, key), ("01a2b5e0-d551-743e-8a43-ce951d67e656", "refill76"))
                elif mm == "refill76next":
                    self.assertEqual((job, key), ("01a2b66d-8c20-7dcb-8469-063c3f07c285", "refill76next"))
                else:
                    self.assertEqual((job, key), (ids[mm], "verify" + mm))
            self.assertIn(f"^FO184,724^ADN,18,10^FN1^FS^FN1^FD{job}^FS^FH_^HV1,36,JOB[,]_0D_0A,L^FS", label)
            self.assertEqual((label.count("^HV"), label.count("^PQ"), label[-7:]), (1, 1, "^PQ1^XZ"))
            self.assertNotIn("^JZ", label)
            elf = subprocess.check_output(["xtensa-esp32s3-elf-nm", str(build / "chalkcut_e2v.elf")])
            self.assertIn(b"rmt_transmit", elf)
            app = (build / "chalkcut_e2v.bin").read_bytes()
            self.assertIn(b"markers=", app)
            self.assertNotIn(b"E2L offline", app)
        else:
            self.assertNotIn("^HV", label)
            self.assertNotIn(b"hv_first_us=", (build / "chalkcut_e2p.bin").read_bytes())

    def test_trial_observations(self):
        app = (build / args["flash_files"]["0x110000"]).read_bytes()
        tags = (b"request_us=", b"out_us=", b"hv_first_us=", b"hs_first_us=", b"match=") if response else (b"~HS framed=",)
        for tag in (b"chalkcut_e2p", b"request heap=", b"min_heap=", *tags):
            with self.subTest(tag=tag):
                self.assertTrue(tag in app, tag)


class Layout(Common, Station if station else Label, unittest.TestCase):
    def test_flash_ranges(self):
        files = args["flash_files"]
        self.assertEqual(files, {"0x0": "bootloader/bootloader.bin", "0x8000": "partition_table/partition-table.bin",
                                 "0x110000": "chalkcut_station.bin" if station else "chalkcut_e2v.bin" if response else "chalkcut_e2p.bin"})
        for start, end in [(0, 0x8000), (0x8000, 0x9000), (0x110000, 0x210000)]:
            size = (build / files[hex(start)]).stat().st_size
            self.assertLess(start, start + size)
            self.assertLessEqual(start + ((size + 4095) & ~4095), end)


unittest.main()
