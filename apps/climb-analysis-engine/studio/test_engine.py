"""Deterministic temporal-contract tests, no private models or footage required."""
import unittest
if __package__:
    from .engine import Decision, background_motion, edge_occluded_sole
else:  # Direct discovery from the studio directory.
    from engine import Decision, background_motion, edge_occluded_sole


class DecisionTests(unittest.TestCase):
    def climb(self):
        d = Decision()
        for i in range(41):
            row = d.step(i / 10, 'UP', 'UP')
        self.assertEqual(row['state'], 'CLIMBING')
        return d

    def test_initial_already_above_boundary_confirms_and_backdates(self):
        d = Decision()
        for i in range(10):
            row = d.step(2 + i / 10, 'UP', 'UP')
            self.assertIsNone(row['cut'])
            self.assertNotEqual(row['state'], 'CLIMBING')
        row = d.step(3, 'UP', 'UP')
        self.assertEqual(row['state'], 'CLIMBING')
        self.assertEqual(row['evidence']['start'], 2)

    def test_landing_cut_uses_first_contact_not_confirmation(self):
        d = self.climb()
        rows = [d.step(4.1 + i / 10, 'DOWN', 'DOWN') for i in range(7)]
        cuts = [r['cut'] for r in rows if r['cut']]
        self.assertEqual(len(cuts), 1)
        self.assertEqual(cuts[0], {'start': 0, 'end': 4.1, 'takeoff': 0})

    def test_preroll_excluded_from_minimum_duration(self):
        d = Decision()
        for i in range(11):
            d.step(2 + i / 10, 'UP', 'UP')
        rows = [d.step(3.1 + i / 10, 'DOWN', 'DOWN', reliable_bilateral=True) for i in range(6)]
        self.assertTrue(all(r['cut'] is None for r in rows))
        self.assertFalse(d.active)

    def test_preroll_one_second_before_takeoff(self):
        d = Decision()
        for i in range(41):
            d.step(2 + i / 10, 'UP', 'UP')
        rows = [d.step(6.1 + i / 10, 'DOWN', 'DOWN', reliable_bilateral=True) for i in range(5)]
        self.assertEqual(next(r['cut'] for r in rows if r['cut'])['start'], 1)

    def test_loss_never_invents_landing(self):
        d = self.climb()
        for i in range(1, 31):
            row = d.step(4 + i / 10, valid=False)
            self.assertIsNone(row['cut'])
        self.assertFalse(d.active)
        self.assertEqual(row['state'], 'UNKNOWN')

    def test_bilateral_up_refutes_landing(self):
        d = self.climb()
        d.step(4.1, 'DOWN', 'DOWN')
        d.step(4.2, 'DOWN', 'DOWN')
        row = d.step(4.3, 'UP', 'UP')
        self.assertIsNone(row['evidence']['landing_first'])
        self.assertTrue(d.active)

    def test_thigh_cannot_initiate_or_confirm_alone(self):
        d = self.climb()
        for i in range(1, 11):
            row = d.step(4 + i / 10, thighs=(True, True))
            self.assertIsNone(row['cut'])
            self.assertIsNone(row['evidence']['landing_first'])
        self.assertTrue(d.active)

    def test_same_side_anchor_and_no_double_counting(self):
        d = self.climb()
        d.step(4.1, 'GUARD', 'UNKNOWN', low=(True, False), shins=(False, True))
        self.assertIsNone(d.contact)
        d.step(4.2, 'GUARD', 'UNKNOWN', low=(True, False), shins=(True, True), thighs=(True, True))
        row = d.step(4.3, 'GUARD', 'UNKNOWN', low=(True, False), shins=(True, True), thighs=(True, True))
        self.assertAlmostEqual(row['evidence']['landing_weighted_seconds'], .06)
        self.assertIsNone(row['cut'])

    def test_thigh_backup_requires_same_side_contact_anchor(self):
        d = self.climb()
        d.step(4.1, 'GUARD', 'UNKNOWN', low=(True, False), shins=(True, False))
        row = d.step(4.2, 'GUARD', 'UNKNOWN', thighs=(False, True))
        self.assertEqual(row['evidence']['landing_weighted_seconds'], 0)
        row = d.step(4.3, 'GUARD', 'UNKNOWN', thighs=(True, False))
        self.assertEqual(row['evidence']['landing_weighted_seconds'], 0)
        row = d.step(4.4, 'GUARD', 'UNKNOWN', low=(True, False), shins=(True, False))
        self.assertAlmostEqual(row['evidence']['landing_weighted_seconds'], .06)

    def test_limb_evidence_has_equal_weight_but_no_sole_cannot_confirm(self):
        d = self.climb()
        for i in range(1, 11):
            row = d.step(4 + i / 10, 'GUARD', 'UNKNOWN', low=(True, False), shins=(True, False))
            self.assertIsNone(row['cut'])
        self.assertAlmostEqual(row['evidence']['landing_weighted_seconds'], .48)
        self.assertTrue(d.active)

    def test_weighted_backups_can_confirm_with_observed_bilateral_contact(self):
        d = self.climb()
        d.step(4.1, 'DOWN', 'DOWN')
        d.step(4.2, 'DOWN', 'DOWN')
        for i in range(3, 10):
            row = d.step(4 + i / 10, 'GUARD', 'UNKNOWN', low=(True, False), shins=(True, False))
        self.assertIsNotNone(row['cut'])
        self.assertAlmostEqual(row['cut']['end'], 4.1)

    def test_unknown_is_not_credited_and_long_unknown_resets(self):
        d = self.climb()
        d.step(4.1, 'DOWN', 'DOWN')
        d.step(4.2, 'DOWN', 'DOWN')
        d.step(4.3, valid=False)
        row = d.step(4.4, 'DOWN', 'DOWN')
        self.assertAlmostEqual(row['evidence']['landing_weighted_seconds'], .1)
        d.step(4.5)
        d.step(4.6)
        row = d.step(4.7)
        self.assertIsNone(row['evidence']['landing_first'])
        self.assertTrue(d.active)

    def test_reliable_bilateral_down_fast_path(self):
        d = self.climb()
        rows = [d.step(4.1 + i / 10, 'DOWN', 'DOWN', reliable_bilateral=True) for i in range(4)]
        self.assertIsNotNone(rows[-1]['cut'])

    def test_terminal_edge_contact_can_complete_recent_direct_bilateral_only(self):
        d = self.climb()
        for t in (4.1, 4.2, 4.3):
            d.step(t, 'DOWN', 'DOWN', reliable_bilateral=True)
        self.assertIsNotNone(d.step(4.4, 'DOWN', 'DOWN', terminal_edge_contact=True)['cut'])

    def test_terminal_edge_contact_cannot_start_extend_or_bridge_gap(self):
        for direct, terminal in (((4.1, 4.2), (4.3, 4.4)),
                                 ((), (4.1, 4.2, 4.3, 4.4)),
                                 ((4.1, 4.2, 4.3), (4.7,))):
            d = self.climb()
            for t in direct:
                d.step(t, 'DOWN', 'DOWN', reliable_bilateral=True)
            for t in terminal:
                self.assertIsNone(d.step(t, 'DOWN', 'DOWN', terminal_edge_contact=True)['cut'])
        d = self.climb()
        for t in (4.1, 4.2, 4.3):
            d.step(t, 'DOWN', 'DOWN', reliable_bilateral=True)
        self.assertIsNone(d.step(4.4, 'DOWN', 'UNKNOWN', terminal_edge_contact=True)['cut'])

    def test_edge_geometry_requires_measured_heel_ankle_and_outside_toes(self):
        raw = [[20, 80, 1], [21, 90, 1], [-1, 92, 1], [-2, 93, 1]]
        visible = [True, True, False, False]
        def check():
            return edge_occluded_sole(raw, visible, 0, 1, (2, 3), 100, 100,
                                      lambda j: raw[j][1]-60, 3)
        self.assertTrue(check())
        for j in (0, 1):
            visible[j] = False
            self.assertFalse(check())
            visible[j] = True
        raw[2][0] = 5  # Interior missing toe must not be called edge occlusion.
        self.assertFalse(check())
        raw[2][0] = -1
        raw[0][1] = 61  # Ankle within guard band is not direct mat support.
        self.assertFalse(check())

    def test_short_primary_contact_then_loss_does_not_land(self):
        d = self.climb()
        for t in (4.1, 4.2, 4.3):
            self.assertIsNone(d.step(t, 'DOWN', 'DOWN', reliable_bilateral=True)['cut'])
        for t in (4.4, 4.5, 4.6):
            self.assertIsNone(d.step(t, valid=False)['cut'])

    def test_near_line_split_or_uncertain_primary_cannot_fast_confirm(self):
        for pair, reliable in ((('GUARD', 'GUARD'), True),
                               (('DOWN', 'UP'), True),
                               (('DOWN', 'UNKNOWN'), True),
                               (('DOWN', 'DOWN'), False)):
            d = self.climb()
            rows = [d.step(4.1 + i / 10, *pair, reliable_bilateral=reliable) for i in range(4)]
            self.assertTrue(all(row['cut'] is None for row in rows))

    def test_short_occlusion_breaks_fast_primary_confirmation(self):
        d = self.climb()
        for t in (4.1, 4.2):
            d.step(t, 'DOWN', 'DOWN', reliable_bilateral=True)
        d.step(4.3, valid=False)
        for t in (4.4, 4.5, 4.6):
            self.assertIsNone(d.step(t, 'DOWN', 'DOWN', reliable_bilateral=True)['cut'])

    def test_reset_clears_all_previous_start_credit(self):
        d = Decision()
        for t in (0, .3, .6, .9):
            d.step(t, 'UP', 'UP')
        d.step(1, reset=True)
        row = d.step(1.1, 'UP', 'UP')
        self.assertEqual(row['state'], 'TRANSITION')
        self.assertEqual(row['evidence']['air_elapsed'], 0)
        self.assertIsNone(row['cut'])

    def test_geometry_or_identity_reset_discards_unresolved(self):
        d = self.climb()
        row = d.step(4.1, 'DOWN', 'DOWN', reset=True)
        self.assertIsNone(row['cut'])
        self.assertFalse(d.active)

    def test_five_hz_observations_can_confirm_start_and_landing(self):
        d = Decision()
        for i in range(21):
            row = d.step(i / 5, 'UP', 'UP')
        self.assertEqual(row['state'], 'CLIMBING')
        rows = [d.step(4.2 + i / 5, 'DOWN', 'DOWN') for i in range(4)]
        cut = next(r['cut'] for r in rows if r['cut'])
        self.assertAlmostEqual(cut['end'], 4.2)
        self.assertEqual(cut['takeoff'], 0)

    def test_irregular_live_cadence_uses_source_time(self):
        d = Decision()
        for t in (0, .1, .3, .4, .6, .8, 1.0):
            row = d.step(t, 'UP', 'UP')
        self.assertEqual(row['state'], 'CLIMBING')
        self.assertAlmostEqual(row['evidence']['air_elapsed'], 1.0)

    def test_unobserved_long_gap_does_not_earn_contact_time(self):
        d = self.climb()
        d.step(4.1, 'DOWN', 'DOWN')
        row = d.step(4.5, 'DOWN', 'DOWN')
        self.assertIsNone(row['cut'])
        self.assertEqual(row['evidence']['landing_weighted_seconds'], 0)
        self.assertAlmostEqual(row['evidence']['landing_first'], 4.5)

    def test_missing_sample_at_five_hz_does_not_earn_credit(self):
        d = self.climb()
        d.step(4.2, 'DOWN', 'DOWN')
        d.step(4.4, valid=False)
        row = d.step(4.6, 'DOWN', 'DOWN')
        self.assertIsNone(row['cut'])
        self.assertEqual(row['evidence']['landing_weighted_seconds'], 0)

    def test_three_hz_cadence_confirms_without_long_gap_credit(self):
        d = Decision()
        for i in range(14):
            row = d.step(i * .3, 'UP', 'UP')
        self.assertEqual(row['state'], 'CLIMBING')
        rows = [d.step(4.2 + i * .3, 'DOWN', 'DOWN') for i in range(4)]
        self.assertTrue(any(row['cut'] for row in rows))

    def test_stretched_unknown_observations_cannot_confirm_start(self):
        d = Decision()
        for i in range(20):
            row = d.step(i * .3, 'UP', 'UP', valid=i % 2 == 0)
        self.assertNotEqual(row['state'], 'CLIMBING')
        self.assertIsNone(row['cut'])

    def test_pts_not_frame_counts_and_gap_cannot_confirm(self):
        d = Decision()
        d.step(0, 'UP', 'UP')
        row = d.step(10, 'UP', 'UP')
        self.assertNotEqual(row['state'], 'CLIMBING')
        with self.assertRaises(ValueError):
            d.step(10, 'UP', 'UP')


class BackgroundMotionTests(unittest.TestCase):
    def setUp(self):
        try:
            import cv2
            import numpy
        except ImportError:
            self.skipTest('Optional inference dependencies unavailable')
        self.cv, self.np = cv2, numpy
        self.motion = background_motion
        rng = numpy.random.default_rng(42)
        self.image = rng.integers(0, 256, (320, 180), dtype=numpy.uint8)

    def test_empty_and_static_background_do_not_move(self):
        empty = self.np.zeros_like(self.image)
        self.assertFalse(self.motion(empty, empty)[0])
        self.assertFalse(self.motion(self.image, self.image)[0])

    def test_broad_camera_translation_is_detected(self):
        moved = self.cv.warpAffine(self.image, self.np.float32([[1, 0, 15], [0, 1, 0]]), (180, 320))
        self.assertTrue(self.motion(self.image, moved)[0])

    def test_local_person_motion_is_not_camera_motion(self):
        moved = self.image.copy()
        moved[120:230, 50:130] = self.np.roll(moved[120:230, 50:130], 15, axis=1)
        self.assertFalse(self.motion(self.image, moved)[0])


if __name__ == '__main__':
    unittest.main()
