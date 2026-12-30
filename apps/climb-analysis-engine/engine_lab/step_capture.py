"""Synthetic, in-memory decision inputs. No Field activation, writer or research handoff."""
from dataclasses import dataclass
from types import SimpleNamespace

from engine_lab.decision_replay import Observation
from studio import input_release


@dataclass(frozen=True, slots=True)
class CapturedSegment:
    input_sha256: str
    segment_id: int
    observations: tuple[Observation, ...]


def capture_synthetic_segment(pin, segment_id, samples):
    """Run one finite synthetic (source seconds, pixels) segment on a fresh pinned input."""
    if type(segment_id) is not int or segment_id < 0:
        raise ValueError("expected nonnegative segment number")
    source = input_release.select_release(pin)
    field = source.create()
    direct = field.decision.step
    observations = []

    def capture(t, left, right, *, shins, thighs, low, **flags):
        obs = Observation(schema="chalkcut.decision-step.v1", t=t, left=left, right=right,
                          shins=tuple(shins), thighs=tuple(thighs), low=tuple(low), **flags)
        if observations and t - observations[-1].t > source.max_gap:
            raise ValueError("source gap requires a new segment")
        row = direct(t, left, right, shins=shins, thighs=thighs, low=low, **flags)
        observations.append(obs)
        return row

    field.decision = SimpleNamespace(step=capture)
    for seconds, pixels in samples:
        before = len(observations)
        field.step(pixels, seconds)
        if len(observations) != before + 1:
            raise ValueError("expected one decision call per synthetic frame")
    return CapturedSegment(field.input_sha256, segment_id, tuple(observations))
