"""Lab-only A/B of one #83 synthetic segment; no model, trace sink or release selection."""
from typing import NamedTuple

from engine_lab.decision_replay import replay
from engine_lab.step_capture import CapturedSegment
from studio.engine import Decision


class _NoTerminalEdge(Decision):
    """Synthetic candidate: a clipped toe cannot complete the fast landing chain."""
    def step(self, *args, terminal_edge_contact, **kwargs):
        return super().step(*args, terminal_edge_contact=False, **kwargs)


class RuleRun(NamedTuple):
    rule: str
    rows: tuple


class SegmentComparison(NamedTuple):
    input_sha256: str
    segment_id: int
    baseline: RuleRun
    candidate: RuleRun


def compare_rules(segment: CapturedSegment, baseline: str, candidate: str) -> SegmentComparison:
    """Compare checkout-decision and/or synthetic-no-terminal-edge-v1 on unchanged inputs."""
    if type(segment) is not CapturedSegment or type(segment.observations) is not tuple:
        raise TypeError("expected a synthetic CapturedSegment with immutable observations")
    rules = {"checkout-decision": Decision, "synthetic-no-terminal-edge-v1": _NoTerminalEdge}
    if baseline not in rules or candidate not in rules:
        raise ValueError("unknown Lab decision rule")

    def run(rule):
        return RuleRun(rule, replay(segment.observations, decision_factory=rules[rule]))

    return SegmentComparison(segment.input_sha256, segment.segment_id, run(baseline), run(candidate))
