import unittest

from clip_evaluation_checks import cut, label
from engine_lab.evaluation_summary import summarize

HOUR = 3_600_000_000


def span(key, start, end, *, media="401", kind="no_climb"):
    return label(key, (start, start), (end, end), media=media, kind=kind)


class EvaluationSummaryTests(unittest.TestCase):
    sources = {key: dict(session="101", parent_source="201", split="dev", blind=False,
                         first_us=-100, last_us=10 * HOUR, research_allowed=True,
                         purpose="engine_evaluation", until="2099-12-31", root_id="301")
               for key in ("401", "402")}

    def report(self, labels, cuts=(), start=0, end=0):
        return summarize(self.sources, iter(labels), iter(cuts),
                         start_tolerance_us=start, end_tolerance_us=end)

    def test_rejects_conflicts_duplicates_and_invalid_predictions_or_tolerances(self):
        negative = span("1", 0, 20)
        for labels, cuts, start, error in [
            ([negative, span("2", 10, 30, kind="occluded")], [], 0, "conflicting complete negative"),
            ([negative, negative], [], 0, "duplicate label ID"),
            ([], [cut("1", 0, 10, "999")], 0, "unknown media"),
            ([], [], -1, "nonnegative integer tolerances"),
        ]:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                self.report(labels, cuts, start)

    def test_counts_and_signed_boundaries_come_from_one_to_one_matches(self):
        labels = [span("1", 10, 50, kind="attempt"), span("2", 10, 50, media="402", kind="attempt"),
                  span("3", 60, 80, kind="attempt"), span("4", 80, 90)]
        cuts = [cut("7", 8, 53), cut("8", 32, 42), cut("9", 13, 49, "402"), cut("6", 81, 82)]
        for ls, cs in [(labels, cuts), (labels[::-1], cuts[::-1])]:
            report = self.report(ls, cs, 3, 3)
            self.assertEqual(report.matches, (("7", "1", -2, 3), ("9", "2", 3, -1)))
            self.assertEqual((report.matched, report.missed, report.reviewed_attempts), (2, 1, 3))
            self.assertEqual((report.false_positives, report.unscored, report.predictions), (1, 1, 4))

    def test_no_reviewed_negative_or_match_has_no_rate_or_timing_sample(self):
        report = self.report([span("1", 0, 10, kind="unobservable")], [cut("1", 0, 10)])
        self.assertEqual((report.reviewed_negative_us, report.false_positives_per_negative_hour),
                         (0, None))
        self.assertEqual((report.reviewed_attempts, report.matched, report.matches), (0, 0, ()))
        self.assertEqual((report.false_positives, report.unscored, report.predictions), (0, 1, 1))

    def test_reviewed_duration_unions_half_open_spans_per_source(self):
        labels = [span("1", 15, 25), span("2", 0, 10), span("3", 5, 15), span("4", 6, 8),
                  span("5", 30, 31), span("6", 0, 10, media="402"), span("7", 25, 30, kind="unlabeled")]
        self.assertEqual(self.report(labels).reviewed_negative_us, 36)

    def test_rate_pools_unequal_reviewed_durations_not_source_rates(self):
        labels = [span("1", 0, HOUR), span("2", HOUR // 2, HOUR),
                  span("3", 0, 3 * HOUR, media="402")]
        cuts = [cut("1", 0, 10), cut("2", 0, 10, "402"), cut("3", HOUR - 1, HOUR + 1)]
        report = self.report(labels, cuts)
        self.assertEqual((report.reviewed_negative_us, report.false_positives, report.unscored),
                         (4 * HOUR, 2, 1))
        self.assertEqual(report.false_positives_per_negative_hour, 0.5)
        self.assertEqual(self.report(labels).false_positives_per_negative_hour, 0.0)

    def test_lazy_cuts_cannot_change_exposure_after_labels_were_validated(self):
        negative = span("1", 0, HOUR)

        def cuts():
            negative[1]["end_us"] = [2 * HOUR, 2 * HOUR]
            yield cut("1", HOUR, 2 * HOUR)

        report = self.report([negative], cuts())
        self.assertEqual((report.false_positives, report.reviewed_negative_us), (1, 2 * HOUR))

    def test_unobservable_duration_unions_only_explicit_intervals_per_source(self):
        spans = [span("1", 0, 10, kind="unobservable"), span("2", 5, 15, kind="unobservable"),
                 span("3", 15, 20, kind="unobservable"),
                 span("4", 5, 15, media="402", kind="unobservable")]
        others = [span("5", 30, 40, kind="unlabeled"), span("6", 40, 50, kind="occluded"),
                  span("7", 50, 60, kind="unidentifiable"), span("8", 70, 80),
                  span("9", 90, 100, kind="attempt")]
        cuts = [cut("1", 2, 9), cut("2", 72, 79), cut("3", 90, 100)]
        for labels, expected in [(others, 0), (spans + others, 30), ((others + spans)[::-1], 30)]:
            with self.subTest(expected=expected):
                report = self.report(labels, cuts)
                self.assertEqual(getattr(report, "reviewed_unobservable_us", None), expected)
                self.assertEqual((report.reviewed_negative_us, report.false_positives), (10, 1))
                self.assertEqual((report.matched, report.missed, report.unscored), (1, 0, 1))
