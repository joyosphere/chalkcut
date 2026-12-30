"""W2p identity rules that the sealed shell must keep: legend, type roles, strip direction."""
import ast
from html.parser import HTMLParser
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1] / "studio"
INDEX = ROOT / "static" / "index.html"
STYLES = [ROOT / "static" / "app.css", ROOT / "static" / "review.css"]
ENGINE = ROOT / "engine.py"


def engine_constant(name):
    for node in ast.parse(ENGINE.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise AssertionError(name + " must be a literal module constant in engine.py")


def rules():
    css = "".join(re.sub(r"/\*.*?\*/", "", p.read_text(encoding="utf-8"), flags=re.S) for p in STYLES)
    css = re.sub(r"@media[^{]*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}", "", css)  # Base rules only.
    found = {}
    for selectors, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        declared = dict(part.split(":", 1) for part in body.split(";") if ":" in part)
        for selector in selectors.split(","):
            found.setdefault(" ".join(selector.split()), {}).update(
                {key.strip(): value.strip() for key, value in declared.items()})
    return found


class Shell(HTMLParser):
    def __init__(self):
        super().__init__()
        self.nodes = []

    def handle_starttag(self, tag, attrs):
        self.nodes.append(dict(attrs))


class FieldDesignConformanceTests(unittest.TestCase):
    def shell(self):
        parsed = Shell()
        parsed.feed(INDEX.read_text(encoding="utf-8"))
        return parsed.nodes

    def test_overlay_colors_have_a_legend_that_matches_the_engine(self):
        colors = engine_constant("OVERLAY_COLORS_BGR")
        self.assertEqual(set(colors), {"mat", "person", "left", "right", "other"})
        keys = [node["data-overlay-key"] for node in self.shell() if "data-overlay-key" in node]
        self.assertEqual(keys, ["mat", "person", "left", "right"])
        legend, = [node for node in self.shell() if node.get("id") == "overlay-legend"]
        self.assertEqual((legend.get("role"), legend.get("aria-label")), ("group", "Overlay colors"))
        css = rules()
        for key in keys:
            blue, green, red = colors[key]
            with self.subTest(key=key):
                self.assertEqual(css[f'[data-overlay-key="{key}"]']["--overlay-color"],
                                 f"#{red:02x}{green:02x}{blue:02x}")

    def test_legend_shows_only_while_the_overlay_version_plays(self):
        css = rules()
        self.assertEqual(css[".overlay-legend"]["display"], "none")
        shown = '.review-pane:has(#view-overlay[aria-pressed="true"]:not(:disabled)) .overlay-legend'
        self.assertEqual(css[shown]["display"], "flex")

    def test_left_and_right_joints_follow_the_whole_body_layout(self):
        # COCO-WholeBody: 5-16 alternate left/right; 17-19 are the left foot, 20-22 the right foot.
        self.assertEqual(set(engine_constant("LEFT_JOINTS")), {5, 7, 9, 11, 13, 15, 17, 18, 19})
        self.assertEqual(set(engine_constant("RIGHT_JOINTS")), {6, 8, 10, 12, 14, 16, 20, 21, 22})
        source = ENGINE.read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"j\s*%\s*2", source), "joint colour must not come from index parity")
        self.assertIn("OVERLAY_COLORS_BGR['left' if j in LEFT_JOINTS else 'right' if j in RIGHT_JOINTS else 'other']", source)

    def test_titles_use_the_display_face(self):
        css = rules()
        for selector in (".pane-heading h1", ".pane-heading h2", ".stage-empty h2", ".drop-target h2",
                         ".filmstrip-heading h2"):
            with self.subTest(selector=selector):
                self.assertIn("'Bodoni Moda'", css[selector].get("font-family", ""))
        for selector in (".decision", ".state-indicator"):  # Evidence never uses the display face.
            with self.subTest(selector=selector):
                self.assertNotIn("Bodoni", css[selector].get("font-family", "") + css[selector].get("font", ""))

    def test_measurements_use_the_mono_face(self):
        css = rules()
        for selector in (".evidence-detail dd", "#camera-profile"):
            with self.subTest(selector=selector):
                self.assertEqual(css[selector].get("font-family"), "var(--mono)")
        for selector in ("#clip-meta", "#trace-status"):  # Guidance sentences that carry a number.
            with self.subTest(selector=selector):
                self.assertNotIn("font-family", css[selector])
                self.assertEqual(css[selector].get("font-variant-numeric"), "tabular-nums")

    def test_camera_profile_sits_on_the_option_row(self):
        self.assertEqual(rules()[".camera-options .technical-note"]["margin-top"], "0")

    def test_frame_summary_clears_the_caption_drawn_into_the_video(self):
        css = rules()
        # The caption sits at the top of the frame, wherever the stage letterboxes the video.
        styles = "".join(path.read_text(encoding="utf-8") for path in STYLES)
        placed = re.findall(r"\.review-overlay-hud \{([^}]*)\}", styles)
        anchored = [body for body in placed if "left:" in body]
        self.assertEqual(len(anchored), 3, "base, fullscreen and compact placements")
        for body in anchored:
            self.assertIn("bottom:", body)
            self.assertNotIn("top:", body)

    def test_strip_buttons_name_the_newest_first_direction(self):
        labels = {node["id"]: node.get("aria-label") for node in self.shell() if "id" in node}
        self.assertEqual(labels["strip-prev"], "Scroll to newer clips")
        self.assertEqual(labels["strip-next"], "Scroll to older clips")


if __name__ == "__main__":
    unittest.main()
