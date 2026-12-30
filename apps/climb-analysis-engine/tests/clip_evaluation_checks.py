from itertools import product
import unittest

from engine_lab.clip_evaluation import Cut, evaluate


def label(key, start, end, *, media="401", kind="attempt", **changes):
    return key, dict(media=media, kind=kind, start_us=list(start), end_us=list(end),
                     human_reviewed=True, reviewer="501", prediction_seen=False,
                     ownership="unknown", owner=None) | changes


def cut(key, start, end, media="401"):
    return Cut(key, media, start, end)


class ClipEvaluationTests(unittest.TestCase):
    sources = {key: dict(session="101", parent_source="201", split="dev", blind=False,
                         first_us=-100, last_us=1000, research_allowed=True,
                         purpose="engine_evaluation", until="2099-12-31", root_id="301")
               for key in ("401", "402")}

    def score(self, labels, cuts, start=0, end=0):
        return evaluate(self.sources, labels, cuts, start_tolerance_us=start, end_tolerance_us=end)

    def test_uncertain_windows_and_separate_inclusive_tolerances(self):
        labels = [label("1", (-10, -5), (30, 40))]
        for start, end, expected in [(-12, 43, (-2, 3)), (-3, 27, (2, -3)),
                                     (-7, 35, (0, 0)), (-5, 30, (0, 0)), (-13, 30, None), (-10, 44, None)]:
            with self.subTest(start=start, end=end):
                score = self.score(labels, [cut("8", start, end)], 2, 3)["401"]
                if expected is None:
                    self.assertEqual((score.missed, score.unscored), (("1",), ("8",)))
                else:
                    self.assertEqual(score.matches, (("8", "1", *expected),))

    def test_source_boundaries_include_missed_and_unscored_ids(self):
        score = self.score([label("1", (0, 0), (10, 10))], [cut("8", 0, 10, "402")])
        self.assertEqual((score["401"].matches, score["401"].missed), ((), ("1",)))
        self.assertEqual((score["402"].matches, score["402"].unscored), ((), ("8",)))

    def test_reassigns_locally_nearest_to_maximize_count(self):
        labels = [label("1", (0, 0), (30, 30)), label("2", (10, 10), (30, 30))]
        score = self.score(labels, [cut("7", 4, 30), cut("8", 0, 30)], 6)["401"]
        self.assertEqual(score.matches, (("7", "2", -6, 0), ("8", "1", 0, 0)))

    def test_minimizes_total_error_after_cardinality(self):
        labels = [label("1", (0, 0), (30, 30)), label("2", (10, 10), (30, 30))]
        score = self.score(labels, [cut("7", 4, 30), cut("8", 0, 30)], 10)["401"]
        self.assertEqual(score.matches, (("7", "2", -6, 0), ("8", "1", 0, 0)))

    def test_id_ties_are_independent_of_both_input_orders(self):
        labels = [label(k, (0, 0), (10, 10)) for k in ("1", "2")]
        cuts = [cut(k, 0, 10) for k in ("7", "8", "9")]
        for ls in (labels, labels[::-1]):
            for cs in (cuts, cuts[::-1]):
                score = self.score(ls, cs)["401"]
                self.assertEqual(score.matches, (("7", "1", 0, 0), ("8", "2", 0, 0)))
                self.assertEqual(score.unscored, ("9",))

    def test_only_wholly_reviewed_negative_cuts_are_scored(self):
        spans = [(0, 10), (7, 12), (12, 15), (16, 20)]
        labels = [label(str(i), (a, a), (b, b), kind="no_climb")
                  for i, (a, b) in enumerate(spans, 1)]
        for i, kind in enumerate(("unlabeled", "occluded", "unobservable", "unidentifiable"), 5):
            labels.append(label(str(i), (22, 22), (30, 30), kind=kind))
        cuts = [cut("1", 0, 15), cut("2", 14, 17), cut("3", -1, 1), cut("4", 22, 30),
                cut("5", 40, 50), cut("6", 0, 15, "402")]
        scores = self.score(labels, cuts)
        self.assertEqual(scores["401"].reviewed_negative, ("1",))
        self.assertEqual(scores["401"].unscored, ("2", "3", "4", "5"))
        self.assertEqual(scores["402"].unscored, ("6",))

    def test_invalid_inputs_rejected(self):
        entry = label("1", (1, 2), (3, 4))
        candidates = [cut("7", 1, 4)]
        invalid = [([entry, entry], []), ([], candidates * 2)]
        for a, b in [(True, 3), (1, 3.5), (4, 4), (4, 3), (-101, 3), (1, 1001)]:
            invalid.append(([], [cut("8", a, b)]))
        for record in [cut("/path", 1, 3), cut("1", 1, 3, "499"), (1, 2)]:
            invalid.append(([], [record]))
        for changes in [dict(human_reviewed=False), dict(start_us=[1, 3]),
                        dict(end_us=[3.5, 4]), dict(kind="other"), dict(path="private")]:
            invalid.append(([(entry[0], entry[1] | changes)], []))
        invalid.append(([entry, label("2", (0, 0), (3, 3), kind="no_climb")], []))
        for args in invalid + [([], [], a, b) for a, b in [(True, 0), (0, -1), (0.5, 0)]]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.score(*args)

    def test_oversized_assignment_is_rejected_not_approximated(self):
        labels = [label("1", (0, 0), (30, 30))]
        with self.assertRaisesRegex(ValueError, "assignment limit"):
            self.score(labels, [cut(str(i), 0, 30) for i in range(1, 130)])

    def test_small_assignments_agree_with_exhaustive_scoring(self):
        # Independent oracle, including ties, dummy assignments and end costs.
        bounds = [(0, 12), (4, 10), (3, 14)]
        labels = [label(str(i), (a, a), (b, b)) for i, (a, b) in enumerate(bounds, 1)]
        for times in product([(1, 11), (1, 13), (5, 12), (0, 16)], repeat=3):
            cuts = [cut(str(i), a, b) for i, (a, b) in enumerate(times, 1)]
            candidates = []
            for ranks in product(range(4), repeat=3):  # 3 means unmatched
                pairs = [(i, j) for i, j in enumerate(ranks) if j < 3]
                if len({j for _, j in pairs}) != len(pairs):
                    continue
                errors = [(abs(times[i][0] - bounds[j][0]), abs(times[i][1] - bounds[j][1]))
                          for i, j in pairs]
                if all(a <= 3 and b <= 2 for a, b in errors):
                    candidates.append((-len(pairs), sum(a + b for a, b in errors), ranks))
            ranks = min(candidates)[2]
            expected = [(cuts[i].id, labels[j][0]) for i, j in enumerate(ranks) if j < 3]
            matches = self.score(labels, cuts, 3, 2)["401"].matches
            self.assertEqual([(m.cut_id, m.attempt_id) for m in matches], expected, times)
