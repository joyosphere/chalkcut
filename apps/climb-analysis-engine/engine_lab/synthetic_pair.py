"""Explicit in-process admission for a trusted Lab and synthetic Field fixture."""
from tempfile import gettempdir

from engine_lab._synthetic_lifetime import Lifetime, PairBusy, PairClosed
from engine_lab._synthetic_roots import check_lab_temp, validate_roots
from engine_lab.manual_selection import SyntheticLab

__all__ = ["SyntheticPair", "PairBusy", "PairClosed"]


class SyntheticPair:
    """Construct inside an active caller-owned ExitStack (scope) on the owner thread.

    Supply synthetic pins, fake sources and an existing trusted temporary parent.
    Keep paths stable. Close from outside admitted work and Studio workers.
    Standalone Lab, Studio and Import do not participate in this pair's admission.
    """

    def __init__(self, baseline_pin, field_root, revision_root, *, parent, scope,
                 camera_factory, file_factory):
        self._field, self._revisions = validate_roots(parent, field_root, revision_root,
                                                      lab_temp=gettempdir())
        if not callable(camera_factory) or not callable(file_factory):
            raise TypeError("synthetic camera and file factories are required")
        self._lab = SyntheticLab(baseline_pin, field_shared=True)
        self._owner = Lifetime(self._field, admit_input=self._lab.admit_input,
                               camera_factory=camera_factory, file_factory=file_factory)
        scope.callback(self._owner.close)
        self._owner.open()

    def start_live(self, device, rotation, require4k, ids):
        return self._owner.start_live(device, rotation, require4k, ids)

    def stop_live(self):
        self._owner.stop_live()

    def evaluate(self, candidate_pin):
        def evaluate_outside_field():
            check_lab_temp(self._field, gettempdir())
            return self._lab.evaluate(candidate_pin)

        return self._owner.run_batch(evaluate_outside_field)

    def evaluate_revision(self, candidate_pin, revision):
        return self._owner.run_batch(self._lab.evaluate_revision, candidate_pin,
                                     self._revisions, revision)

    def select(self, comparison):
        return self._lab.select(comparison)

    def close(self):
        self._owner.close()
