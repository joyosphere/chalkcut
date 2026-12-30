import unittest

import clip_evaluation_checks as timing
from clip_evaluation_checks import cut, label
from engine_lab.ownership_evaluation import evaluate_ownership


def attempt(key, start, owner=None, media="401"):
    return label(key, (start, start), (start + 5, start + 5), media=media,
                 ownership="unknown" if owner is None else "confirmed", owner=owner)


class OwnershipEvaluationTests(unittest.TestCase):
    def report(self, labels=(), cuts=(), owners=()):
        return evaluate_ownership(timing.ClipEvaluationTests.sources, iter(labels), iter(cuts), iter(owners),
                                  start_tolerance_us=0, end_tolerance_us=0)

    def test_no_emitted_cut_is_not_an_ownership_sample(self):
        report = self.report([attempt("1", 10, "81")])
        self.assertEqual(report, (0, 0, 0, 0, 0, 0, 0))
        self.assertEqual((report.predictions, report.verified_assignments), (0, 0))
        self.assertIsNone(report.wrong_owner_rate)
        self.assertFalse(report.wrong_owner_veto)

    def test_one_wrong_owner_vetoes_many_correct_assignments(self):
        labels = [attempt(str(i), i * 10, "81") for i in range(1, 21)]
        cuts = [cut(str(100 + i), i * 10, i * 10 + 5) for i in range(1, 21)]
        owners = [(c.id, "81") for c in cuts]
        for last_owner, wrong in [("82", 1), ("81", 0)]:
            owners[-1] = (cuts[-1].id, last_owner)
            report = self.report(labels, cuts, reversed(owners))
            self.assertEqual((report.verified_correct, report.verified_wrong), (20 - wrong, wrong))
            self.assertEqual((report.verified_assignments, report.predictions), (20, 20))
            self.assertEqual(report.wrong_owner_rate, wrong / 20)
            self.assertIs(report.wrong_owner_veto, bool(wrong))

    def test_unverified_and_withheld_are_distinct_on_each_matched_cut(self):
        labels = [attempt("1", 10), attempt("2", 20), attempt("3", 30, "81")]
        cuts = [cut("4", 10, 15), cut("5", 20, 25), cut("6", 30, 35)]
        report = self.report(labels, cuts, [("4", "82"), ("5", None), ("6", None)])
        self.assertEqual((report.unknown_assigned, report.unknown_withheld, report.verified_withheld),
                         (1, 1, 1))
        self.assertEqual((report.verified_assignments, report.predictions), (0, 3))
        self.assertIsNone(report.wrong_owner_rate)
        self.assertFalse(report.wrong_owner_veto)

    def test_unmatched_cuts_never_borrow_ownership_from_another_source_or_interval(self):
        labels = [attempt("1", 10, "81"), attempt("2", 10, "82", media="402"),
                  attempt("3", 30, "81"),
                  label("4", (40, 40), (45, 45), media="402", kind="unobservable"),
                  label("5", (50, 50), (55, 55), media="402", kind="no_climb")]
        cuts = [cut("6", 10, 15, "402"), cut("7", 30, 35, "402"), cut("8", 40, 45, "402"),
                cut("9", 50, 55, "402"), cut("10", 60, 65)]
        owners = [("6", "82"), ("7", "81"), ("8", "82"), ("9", "82"), ("10", None)]
        report = self.report(reversed(labels), cuts, owners)
        self.assertEqual((report.unmatched_assigned, report.unmatched_withheld), (3, 1))
        self.assertEqual((report.verified_correct, report.verified_wrong, report.predictions), (1, 0, 5))

    def test_invalid_or_missing_owner_records_never_count_as_withheld(self):
        for owners, error in [
            ([], "missing cut"),
            ([("7", None), ("7", "81")], "duplicate cut"),
            ([("7", None), ("8", None)], "unknown cut"),
            ([("/cut", None)], "local pseudonym"),
            ([("7", "")], "local pseudonym"),
            ([("7", True)], "local pseudonym"),
            (["78"], "expected cut-owner pair"),
        ]:
            with self.subTest(owners=owners), self.assertRaisesRegex(ValueError, error):
                self.report([], [cut("7", 0, 5)], owners)
