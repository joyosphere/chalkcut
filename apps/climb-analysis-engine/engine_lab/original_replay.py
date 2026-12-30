"""Replay trusted in-memory captures, not a certificate of a segment's origin."""
from engine_lab.decision_replay import Observation, replay
from engine_lab.step_capture import CapturedSegment
from studio import input_release


def replay_original(segment: CapturedSegment, approved_pin: str) -> tuple:
    """Replay using a fresh Field decision from the independently supplied release pin."""
    if type(segment) is not CapturedSegment or type(segment.observations) is not tuple:
        raise TypeError("expected a synthetic CapturedSegment with immutable observations")
    field = input_release.select_release(approved_pin).create()
    if field.input_sha256 != segment.input_sha256:
        raise ValueError("segment digest differs from the verified Field input")
    for obs in segment.observations:
        if type(obs) is not Observation:
            raise TypeError("expected a versioned Observation, not a display row")
        if obs.schema != "chalkcut.decision-step.v1":
            raise ValueError("unsupported decision input schema")
    return replay(segment.observations, decision_factory=lambda: field.decision)
