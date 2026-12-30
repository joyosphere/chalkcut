import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from clip_evaluation_checks import cut, label
from engine_lab.clip_evaluation import evaluate
from engine_lab.event_topology import evaluate_topology
from test_dataset import source


def attempt(key, start, end, media="401"):
    return label(key, (start, start), (end, end), media=media)


class EventTopologyTests(unittest.TestCase):
    sources = {key: source(first_us=0) for key in ("402", "401")}

    def report(self, labels=(), cuts=(), tolerance=0):
        return evaluate_topology(self.sources, iter(labels), iter(cuts),
                                 start_tolerance_us=tolerance, end_tolerance_us=tolerance)

    def test_empty_sources_have_no_events_or_timing_samples(self):
        result = self.report()
        self.assertEqual(list(result), ["401", "402"])
        for row in result.values():
            self.assertEqual(row, (((), (), (), ()), (), (), ()))

    def test_canonical_timing_score_and_partial_negative_are_unchanged(self):
        labels = [attempt("1", 10, 20), label("2", (30, 30), (40, 40), kind="no_climb")]
        cuts = [cut("7", 9, 21), cut("8", 35, 42), cut("9", 30, 32)]
        scores = evaluate(self.sources, labels, cuts, start_tolerance_us=1, end_tolerance_us=1)
        result = self.report(labels, cuts, 1)
        self.assertEqual({s: row.score for s, row in result.items()}, scores)
        self.assertEqual(result["401"].score.unscored, ("8",))
        self.assertEqual(result["401"][1:], ((), (), ()))

    def test_rejects_invalid_input_before_diagnosis(self):
        item = attempt("1", 10, 20)
        for labels, cuts, tol, reason in [
            ([item, item], [], 0, "duplicate label ID"),
            ([item], [cut("8", 0, 1)] * 2, 0, "duplicate cut ID"),
            ([], [cut("8", 0, 1, "499")], 0, "unknown media"),
            ([], [], True, "tolerances"),
        ]:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                self.report(labels, cuts, tol)

    def test_three_sequential_pieces_are_one_split_even_with_a_timing_match(self):
        cuts = [cut("9", 30, 40), cut("7", 10, 20), cut("8", 20, 25)]
        row = self.report([attempt("7", 10, 40)], cuts, 30)["401"]
        self.assertEqual(row.splits, ((("7",), ("7", "8", "9")),))
        self.assertEqual((row.merges, row.ambiguous), ((), ()))
        self.assertEqual(len(row.score.matches), 1)

    def test_three_sequential_attempts_are_one_merge(self):
        labels = [attempt("3", 30, 40), attempt("2", 20, 30), attempt("1", 0, 10)]
        row = self.report(labels, [cut("7", 9, 31)])["401"]
        self.assertEqual(row.merges, ((("1", "2", "3"), ("7",)),))
        self.assertEqual((row.splits, row.ambiguous), ((), ()))

    def test_boundary_touch_and_uncertain_margins_do_not_link(self):
        item = label("1", (10, 20), (30, 40))
        cuts = [cut("6", 12, 20), cut("7", 19, 21), cut("8", 29, 31), cut("9", 30, 38)]
        row = self.report([item], cuts)["401"]
        self.assertEqual(row.splits, ((("1",), ("7", "8")),))
        self.assertEqual((row.merges, row.ambiguous), ((), ()))

    def test_duplicate_and_sequential_pieces_together_are_ambiguous(self):
        cuts = [cut("7", 10, 18), cut("8", 10, 18), cut("9", 20, 30)]
        row = self.report([attempt("1", 10, 30)], cuts)["401"]
        self.assertEqual(row.ambiguous, ((("1",), ("7", "8", "9")),))
        self.assertEqual((row.splits, row.merges), ((), ()))

    def test_merge_requires_provably_sequential_references(self):
        for second_start in [(18, 18), (18, 23)]:
            with self.subTest(second_start=second_start):
                labels = [attempt("1", 5, 20), label("2", second_start, (30, 30))]
                row = self.report(labels, [cut("9", 5, 30)])["401"]
                self.assertEqual(row.ambiguous, ((("1", "2"), ("9",)),))
                self.assertEqual((row.splits, row.merges), ((), ()))

    def test_many_to_many_chain_is_not_two_simple_events(self):
        labels = [attempt("1", 0, 10), attempt("2", 12, 20)]
        cuts = [cut("6", 0, 3), cut("7", 5, 15), cut("8", 16, 20)]
        row = self.report(labels, cuts)["401"]
        self.assertEqual(row.ambiguous, ((("1", "2"), ("6", "7", "8")),))
        self.assertEqual((row.splits, row.merges), ((), ()))

    def test_source_isolation_and_order_for_one_shot_inputs(self):
        labels = [attempt("2", 0, 8), attempt("10", 10, 18), attempt("3", 0, 8, "402")]
        cuts = [cut("6", 0, 2), cut("5", 6, 8), cut("9", 10, 12), cut("7", 16, 18),
                cut("1", 0, 8, "402")]
        expected = (((("10",), ("7", "9")), (("2",), ("5", "6"))), (), ())
        for ls in (labels, labels[::-1]):
            for cs in (cuts, reversed(cuts)):
                result = self.report(ls, cs)
                self.assertEqual(result["401"][1:], expected)
                self.assertEqual(result["402"][1:], ((), (), ()))
