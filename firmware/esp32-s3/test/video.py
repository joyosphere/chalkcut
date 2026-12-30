"""Compare calibration with the E2P image already checked by layout.py."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

printer, video = map(Path, sys.argv[1:])


def symbols(build, app):
    listing = subprocess.check_output(["xtensa-esp32s3-elf-nm", str(build / (app + ".elf"))], text=True)
    return {line.split()[-1] for line in listing.splitlines()}


class Video(unittest.TestCase):
    def test_offline_only(self):
        flash = json.loads((video / "flasher_args.json").read_text())
        self.assertEqual(flash["flash_files"]["0x110000"], "chalkcut_e2l.bin")
        app = (video / "chalkcut_e2l.bin").read_bytes()
        self.assertTrue(b"E2L offline" in app)
        self.assertFalse((video / "label.h").exists())
        printing = {"usb_host_install", "button", "nvs_open", "nvs_flash_init", "gpio_get_level"}
        self.assertFalse(printing & symbols(video, "chalkcut_e2l"))
        self.assertIn("rmt_transmit", symbols(video, "chalkcut_e2l"))
        default = symbols(printer, "chalkcut_e2p")
        self.assertTrue(printing <= default)
        self.assertNotIn("rmt_transmit", default)
        self.assertFalse({"expired", "completed_us", "receive", "report"} & (default | symbols(video, "chalkcut_e2l")))

    def test_layout(self):
        expected = json.loads((printer / "flasher_args.json").read_text())
        actual = json.loads((video / "flasher_args.json").read_text())
        expected["flash_files"]["0x110000"] = "chalkcut_e2l.bin"
        for key in ("flash_settings", "flash_files"):
            self.assertEqual(actual[key], expected[key])
        table = "partition_table/partition-table.bin"
        self.assertEqual((video / table).read_bytes(), (printer / table).read_bytes())
        self.assertTrue(0 < (video / "chalkcut_e2l.bin").stat().st_size <= 0x100000)
        self.assertTrue(0 < (video / "bootloader/bootloader.bin").stat().st_size <= 0x8000)


unittest.main(argv=sys.argv[:1])
