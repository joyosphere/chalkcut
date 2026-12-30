from hashlib import sha256
from pathlib import Path
import re
from struct import iter_unpack, unpack_from
import unittest


STATIC = Path(__file__).resolve().parents[1] / "studio" / "static"

# Independent pins from the approved handoff, not from the snapshot manifest.
APPROVED_SHA256 = {
    "bodoni-moda.ttf": "550f5e34ee0a828d7941b1fe9bc58b34e5260d3f33a61532e6d0a0114e79a5cf",
    "bodoni-moda-OFL.txt": "931dfe2e0cd3c9443295f5c1d754b8a8403bf060df50c1d5900267ade83d0046",
    "martianmono.ttf": "c3467843ec1c2574b05fbcfd7147c7bfbcf63ddca8fc2bcb9d117f1bfb1b22e7",
    "martianmono-OFL.txt": "ddafd2c3f37ef1d83ef284ca63e159befd3820850c5e9eded14ca52eee92c256",
}
FAMILIES = {"bodoni-moda": "Bodoni Moda", "martianmono": "Martian Mono"}
LICENSE_DESCRIPTION = "SIL Open Font License, Version 1.1"


def sfnt_checksum(data):
    padded = data + bytes(-len(data) % 4)
    return sum(word for (word,) in iter_unpack(">I", padded)) & 0xFFFFFFFF


class FieldTypeAssetsTests(unittest.TestCase):
    def font_asset(self, filename):
        path = STATIC / "fonts" / filename
        self.assertTrue(path.is_file(), f"Missing studio font asset: {filename}")
        return path.read_bytes()

    def sfnt_tables(self, data):
        self.assertGreaterEqual(len(data), 12, "Truncated SFNT header")
        version, count = unpack_from(">4sH", data)
        self.assertEqual(version, b"\x00\x01\x00\x00", "Expected TrueType outlines")
        end_of_directory = 12 + count * 16
        self.assertLessEqual(end_of_directory, len(data), "Truncated SFNT directory")
        tables = {}
        ranges = []
        for tag, checksum, offset, size in iter_unpack(">4sIII", data[12:end_of_directory]):
            self.assertNotIn(tag, tables, f"Duplicate table: {tag!r}")
            self.assertEqual(offset % 4, 0, f"Unaligned table: {tag!r}")
            self.assertGreaterEqual(offset, end_of_directory, tag)
            self.assertLessEqual(offset + size, len(data), tag)
            table = data[offset:offset + size]
            tables[tag] = table
            ranges.append((offset, offset + size))
            if tag == b"head":
                self.assertGreaterEqual(size, 12, "Truncated head table")
                # This checksum treats the whole-font adjustment field as zero.
                table = table[:8] + bytes(4) + table[12:]
            self.assertEqual(sfnt_checksum(table), checksum, f"SFNT table checksum: {tag!r}")
        ranges.sort()
        for (_, end), (start, _) in zip(ranges, ranges[1:]):
            self.assertLessEqual(end, start, "Overlapping SFNT tables")
        required = {b"cmap", b"glyf", b"head", b"hhea", b"hmtx", b"loca", b"maxp", b"name",
                    b"OS/2", b"post"}
        self.assertLessEqual(required, tables.keys())
        self.assertEqual(sfnt_checksum(data), 0xB1B0AFBA, "Whole-font SFNT checksum")
        return tables

    def english_names(self, table):
        self.assertGreaterEqual(len(table), 6, "Truncated naming table")
        version, count, storage = unpack_from(">HHH", table)
        self.assertEqual(version, 0, "Expected the sealed version-0 naming table")
        end_of_records = 6 + count * 12
        self.assertLessEqual(end_of_records, storage)
        self.assertLessEqual(storage, len(table))
        names = {}
        for platform, encoding, language, name_id, size, offset in iter_unpack(
            ">6H", table[6:end_of_records]
        ):
            if (platform, encoding, language) == (3, 1, 0x0409):  # Windows Unicode, en-US.
                start = storage + offset
                self.assertLessEqual(start + size, len(table), name_id)
                self.assertNotIn(name_id, names)
                names[name_id] = table[start:start + size].decode("utf-16-be")
        return names

    def test_assets_match_approved_member_digests(self):
        for filename, digest in APPROVED_SHA256.items():
            with self.subTest(asset=filename):
                self.assertEqual(sha256(self.font_asset(filename)).hexdigest(), digest)

    def test_existing_faces_reference_the_local_truetype_files(self):
        css = (STATIC / "app.css").read_text(encoding="utf-8")
        css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        faces = [
            dict(tuple(part.strip() for part in entry.split(":", 1))
                 for entry in block.split(";") if ":" in entry)
            for block in re.findall(r"@font-face\s*\{([^}]+)\}", css)
        ]
        for stem, family in FAMILIES.items():
            with self.subTest(family=family):
                declarations = [
                    face for face in faces
                    if face.get("font-family", "").strip("'\"").casefold() == family.casefold()
                ]
                self.assertEqual(len(declarations), 1, f"Expected one face for {family}")
                source = re.fullmatch(
                    r"""url\(\s*(['"]?)([^'"\s)]+)\1\s*\)\s+format\(\s*(['"]?)truetype\3\s*\)""",
                    declarations[0].get("src", ""),
                )
                self.assertIsNotNone(source, "Expected a local TrueType source")
                self.assertEqual(source[2], f"/static/fonts/{stem}.ttf")
                self.font_asset(f"{stem}.ttf")

    def test_truetype_storage_and_checksums_are_valid(self):
        for stem in FAMILIES:
            with self.subTest(font=stem):
                self.sfnt_tables(self.font_asset(f"{stem}.ttf"))

    def test_font_identity_and_attribution_match_the_accompanying_ofl(self):
        attributions = (
            ("bodoni-moda", "Version 2.005", "indestructible-type/Bodoni", 2020),
            # Martian Mono embeds 2020 but ships the same authors' 2021 OFL notice.
            ("martianmono", "Version 1.000", "evilmartians/mono", 2021),
        )
        for stem, version, repo, notice_year in attributions:
            with self.subTest(font=stem):
                family = FAMILIES[stem]
                names = self.english_names(self.sfnt_tables(self.font_asset(f"{stem}.ttf"))[b"name"])
                authors = f"The {family} Project Authors (https://github.com/{repo})"
                self.assertEqual(names.get(16, names.get(1)), family)
                self.assertEqual(names.get(5), version)
                self.assertEqual(names.get(0), f"Copyright 2020 {authors}")
                self.assertIn(LICENSE_DESCRIPTION, names.get(13, ""))
                notice = self.font_asset(f"{stem}-OFL.txt").decode("utf-8")
                self.assertEqual(notice.splitlines()[0], f"Copyright {notice_year} {authors}")
                self.assertIn("SIL OPEN FONT LICENSE Version 1.1", notice)
