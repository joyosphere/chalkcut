"""In-memory synthetic inputs to one checkout's Decision.step, not a field trace."""
from dataclasses import dataclass
from fractions import Fraction
from math import isfinite

from studio.engine import Decision


@dataclass(frozen=True, slots=True, kw_only=True)
class Observation:
    schema: str
    t: float | Fraction
    left: str
    right: str
    valid: bool
    shins: tuple[bool, bool]
    thighs: tuple[bool, bool]
    low: tuple[bool, bool]
    reliable_bilateral: bool
    terminal_edge_contact: bool
    reset: bool

    def __post_init__(self):
        if type(self.schema) is not str or self.schema != "chalkcut.decision-step.v1":
            raise ValueError("unsupported decision input schema")
        if type(self.t) is not Fraction and not (type(self.t) is float and isfinite(self.t)):
            raise ValueError("t must be finite source seconds (float or Fraction)")
        for foot in (self.left, self.right):
            if type(foot) is not str or foot not in ("UP", "DOWN", "GUARD", "UNKNOWN"):
                raise ValueError("invalid foot observation")
        for pair in (self.shins, self.thighs, self.low):
            if type(pair) is not tuple or len(pair) != 2 or any(type(bit) is not bool for bit in pair):
                raise ValueError("expected an immutable pair of left and right booleans")
        for flag in (self.valid, self.reliable_bilateral, self.terminal_edge_contact, self.reset):
            if type(flag) is not bool:
                raise ValueError("expected an explicit boolean flag")


def replay(observations, *, decision_factory=Decision):
    """Replay one ordered segment from empty state, without inference or scoring."""
    machine = decision_factory()
    rows = []
    for obs in observations:
        if type(obs) is not Observation:
            raise TypeError("expected a versioned Observation, not a prediction or display row")
        rows.append(machine.step(
            obs.t, obs.left, obs.right, valid=obs.valid, shins=obs.shins, thighs=obs.thighs,
            low=obs.low, reliable_bilateral=obs.reliable_bilateral,
            terminal_edge_contact=obs.terminal_edge_contact, reset=obs.reset))
    return tuple(rows)
