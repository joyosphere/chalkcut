from hashlib import sha256
from pathlib import Path
import re
import unittest
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

from test_field_shell_source import FieldShell


STATIC = Path(__file__).resolve().parents[1] / "studio" / "static"
WORDMARK = "brand/chalkcut-wordmark.svg"
SYNE = "fonts/syne.ttf"
LICENSE = "fonts/syne-OFL.txt"
ORIGIN = "http://field-studio.invalid/"
SVG = "{http://www.w3.org/2000/svg}"

# Digests are pinned by the approved source handoff, not read from a ZIP manifest.
SEALED_SHA256 = {
    WORDMARK: "8d46b10bacba03ed4695a712443b58bb94d1a0f13f2cffa06204e043b8b18f2b",
    SYNE: "ce5ac77142a65cab2248a1a2ebb740b1d4d9c20b52488877d3ff664d1356104a",
    LICENSE: "cc43cdce6f91c57989af8459341c276655e34224e954fa69c2ad700831a742d8",
}


class FieldBrandAssetsTests(unittest.TestCase):
    def asset(self, name):
        path = STATIC / name
        self.assertTrue(path.is_file(), f"{name} is missing from studio/static")
        return path

    def shell(self):
        parsed = FieldShell()
        parsed.feed(self.asset("index.html").read_text(encoding="utf-8"))
        parsed.close()
        base = next((node.attrs["href"] for node in parsed.elements
                     if node.tag == "base" and "href" in node.attrs), ORIGIN)
        return parsed.elements, urljoin(ORIGIN, base)

    def static_reference(self, base, reference, expected):
        url = urlsplit(urljoin(base, reference))
        origin = urlsplit(ORIGIN)
        self.assertEqual((url.scheme, url.netloc), (origin.scheme, origin.netloc), reference)
        self.assertEqual(url.path, f"/static/{expected}", reference)
        return self.asset(expected)

    def test_assets_match_approved_member_digests(self):
        for name, digest in SEALED_SHA256.items():
            with self.subTest(member=name):
                self.assertEqual(sha256(self.asset(name).read_bytes()).hexdigest(), digest, name)

    def test_header_image_and_favicon_resolve_to_the_wordmark(self):
        elements, base = self.shell()
        images = [node for node in elements if node.tag == "img"
                  and any(parent.tag == "a" and "wordmark" in parent.attrs.get("class", "").split()
                          for parent in node.ancestors)]
        icons = [node for node in elements if node.tag == "link"
                 and "icon" in node.attrs.get("rel", "").split()]
        self.assertEqual(len(images), 1)
        self.assertEqual(len(icons), 1)
        self.assertEqual(images[0].attrs.get("alt"), "ChalkCut")
        self.static_reference(base, images[0].attrs.get("src", ""), WORDMARK)
        self.static_reference(base, icons[0].attrs.get("href", ""), WORDMARK)

    def test_shell_stylesheet_resolves_the_syne_font(self):
        elements, base = self.shell()
        stylesheets = [urljoin(base, node.attrs.get("href", "")) for node in elements
                       if node.tag == "link" and "stylesheet" in node.attrs.get("rel", "").split()]
        app_css = urljoin(ORIGIN, "/static/app.css")
        self.assertIn(app_css, stylesheets, "the shell must load the local app stylesheet")
        css = self.static_reference(base, app_css, "app.css").read_text(encoding="utf-8")
        css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        faces = []
        for block in re.findall(r"@font-face\s*\{([^}]+)\}", css):
            declarations = dict(tuple(part.strip() for part in item.split(":", 1))
                                for item in block.split(";") if ":" in item)
            if declarations.get("font-family", "").strip("'\"").casefold() == "syne":
                faces.append(declarations)
        self.assertEqual(len(faces), 1, "the linked stylesheet must declare one Syne face")
        source = re.fullmatch(
            r"""url\(\s*(['"]?)([^'")\s]+)\1\s*\)\s+format\(\s*(['"]?)truetype\3\s*\)""",
            faces[0].get("src", ""),
        )
        self.assertIsNotNone(source, "Syne must reference a TrueType file")
        self.static_reference(app_css, source[2], SYNE)

    def test_wordmark_has_accessible_name_and_only_local_path_art(self):
        data = self.asset(WORDMARK).read_bytes()
        self.assertNotIn(b"<?xml-stylesheet", data)
        self.assertNotIn(b"<!DOCTYPE", data)
        root = ElementTree.fromstring(data)
        self.assertEqual(root.tag, SVG + "svg")
        self.assertEqual(root.get("aria-label"), "ChalkCut")
        allowed = {
            SVG + "svg": {"viewBox", "aria-label"},
            SVG + "g": {"transform"},
            SVG + "path": {"d", "fill", "transform"},
        }
        self.assertTrue(root.findall(".//" + SVG + "path"), "wordmark must contain drawn paths")
        for node in root.iter():
            self.assertIn(node.tag, allowed)
            self.assertLessEqual(set(node.attrib), allowed[node.tag])
            if node.tag == SVG + "path":
                self.assertTrue(node.get("d", "").strip())
                self.assertRegex(node.get("fill", ""), r"^#[0-9a-fA-F]{6}$")

    def test_truetype_font_has_its_supplied_sil_license(self):
        self.assertEqual(self.asset(SYNE).read_bytes()[:4], b"\x00\x01\x00\x00")
        license_text = self.asset(LICENSE).read_text(encoding="utf-8")
        self.assertIn("Copyright 2017 The Syne Project Authors", license_text)
        self.assertIn("SIL OPEN FONT LICENSE Version 1.1", license_text)
