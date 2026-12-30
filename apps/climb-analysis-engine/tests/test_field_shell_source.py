from dataclasses import dataclass, field
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import unittest


STATIC = Path(__file__).resolve().parents[1] / "studio" / "static"
INDEX = STATIC / "index.html"
STYLE = STATIC / "app.css"

# Member digests pinned by the Field Studio source handoff.
INDEX_SHA256 = "d0815db3ee850cbfc2d684a7610e90bb3d17300cf6222415b9bfc406d9d10ae9"
STYLE_SHA256 = "cd80e67fc0702878b384f0bd37afc9d1c69739cac451c73274a629b3ea9be864"


@dataclass(eq=False)
class Element:
    tag: str
    attrs: dict
    ancestors: tuple = field(repr=False)
    text: str = field(default="", repr=False)


class FieldShell(HTMLParser):
    VOID = set("area base br col embed hr img input link meta param source track wbr".split())

    def __init__(self):
        super().__init__()
        self.elements = []
        self.stack = []

    def record(self, tag, attrs):
        node = Element(tag, dict(attrs), tuple(self.stack))
        self.elements.append(node)
        return node

    def handle_starttag(self, tag, attrs):
        node = self.record(tag, attrs)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.record(tag, attrs)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        if self.stack:
            self.stack[-1].text += data


class FieldShellSourceTests(unittest.TestCase):
    def assert_sealed_bytes(self, path, expected):
        actual = sha256(path.read_bytes()).hexdigest() if path.is_file() else None
        self.assertEqual(actual, expected, path.name)

    def test_html_matches_sealed_bytes(self):
        self.assert_sealed_bytes(INDEX, INDEX_SHA256)

    def test_css_matches_sealed_bytes(self):
        self.assert_sealed_bytes(STYLE, STYLE_SHA256)

    def shell(self):
        self.assertTrue(INDEX.is_file(), "index.html must provide the Field Studio shell")
        parsed = FieldShell()
        parsed.feed(INDEX.read_text(encoding="utf-8"))
        parsed.close()
        identified = [node for node in parsed.elements if "id" in node.attrs]
        ids = {node.attrs["id"]: node for node in identified}
        self.assertEqual(len(ids), len(identified), "HTML IDs must be unique")
        return parsed.elements, ids

    def pane(self, elements, ids, heading):
        matches = [node for node in elements if node.tag == "section"
                   and node.attrs.get("aria-labelledby") == heading]
        self.assertEqual(len(matches), 1, heading)
        pane, = matches
        self.assertEqual(pane.ancestors[-1].tag, "main")
        self.assertIn(pane, ids[heading].ancestors, heading)
        self.assertTrue(ids[heading].text.strip(), heading)
        return pane

    def assert_inside(self, ids, container, *names):
        for name in names:
            with self.subTest(id=name):
                self.assertIn(name, ids)
                self.assertIn(container, ids[name].ancestors, name)

    def test_no_file_entry_points(self):
        elements, ids = self.shell()
        self.assertFalse(any("import-trigger" in node.attrs.get("class", "").split() for node in elements))
        self.assertFalse(any(node.attrs.get("type") == "file" and "disabled" not in node.attrs for node in elements))
        self.assertNotIn("drop-target", ids)

    def test_empty_filmstrip_describes_only_existing_clips(self):
        elements, ids = self.shell()
        empty = ids["strip-empty"]
        copy = [n.text.strip() for n in elements if n.text.strip()
                and (n is empty or empty in n.ancestors) and n.tag != "button"]
        self.assertEqual(copy, ["No local clips."])

    def test_live_camera_and_clip_review_have_distinct_surfaces(self):
        elements, ids = self.shell()
        live = self.pane(elements, ids, "live-heading")
        review = self.pane(elements, ids, "review-heading")
        self.assertIsNot(live, review)
        self.assert_inside(ids, live, "camera-form", "live-stage", "live-image")
        self.assert_inside(ids, review, "replay-stage", "replay-video")
        self.assert_inside(ids, ids["live-stage"], "live-image")
        self.assert_inside(ids, ids["replay-stage"], "replay-video")
        self.assertEqual(ids["live-image"].tag, "img")
        self.assertEqual(ids["replay-video"].tag, "video")

    def test_review_owns_the_scrubber_state_timeline_and_playback_versions(self):
        elements, ids = self.shell()
        review = self.pane(elements, ids, "review-heading")
        self.assert_inside(ids, review, "transport", "timeline-help", "view-clean", "view-overlay")
        self.assert_inside(ids, ids["transport"], "scrubber", "state-segments")
        scrubber = ids["scrubber"]
        self.assertEqual((scrubber.tag, scrubber.attrs.get("type")), ("input", "range"))
        self.assertEqual(scrubber.attrs.get("aria-describedby"), "timeline-help")
        self.assertTrue(ids["timeline-help"].text.strip())
        self.assertIs(scrubber.ancestors[-1], ids["state-segments"].ancestors[-1])
        for name, label in (("view-clean", "Clean"), ("view-overlay", "Overlay")):
            with self.subTest(id=name):
                button = ids[name]
                self.assertEqual((button.tag, button.attrs.get("type")), ("button", "button"))
                self.assertEqual(button.text.strip(), label)

    def test_filmstrip_has_its_own_pane_and_navigation_anchors(self):
        elements, ids = self.shell()
        strip = self.pane(elements, ids, "filmstrip-heading")
        self.assertIsNot(strip, self.pane(elements, ids, "live-heading"))
        self.assertIsNot(strip, self.pane(elements, ids, "review-heading"))
        self.assert_inside(ids, strip, "filmstrip", "strip-prev", "strip-next", "clip-count")
        self.assert_inside(ids, ids["filmstrip"], "strip-empty")
        for name in ("strip-prev", "strip-next"):
            self.assertEqual(ids[name].tag, "button", name)

    def test_shell_links_its_stylesheet_and_control_references_resolve(self):
        elements, ids = self.shell()
        self.assertIn("/static/app.css", {node.attrs.get("href") for node in elements
                                         if node.tag == "link" and node.attrs.get("rel") == "stylesheet"})
        for name in ("camera-refresh", "replay-toggle", "scrubber", "playback-speed",
                     "fullscreen", "strip-prev", "strip-next", "dismiss-error"):
            with self.subTest(id=name):
                self.assertIn(name, ids)
                self.assertTrue((ids[name].attrs.get("aria-label") or "").strip())
        for node in elements:
            for attr in ("aria-labelledby", "aria-describedby"):
                if attr in node.attrs:
                    for target in node.attrs[attr].split():
                        self.assertIn(target, ids, attr)
            if node.tag == "use":
                href = node.attrs.get("href", "")
                self.assertTrue(href.startswith("#"), href)
                self.assertIn(href[1:], ids, href)
                self.assertEqual(ids[href[1:]].tag, "symbol", href)
