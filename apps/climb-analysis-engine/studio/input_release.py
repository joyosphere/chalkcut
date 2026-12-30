"""Field input admission, not a full EngineRelease. Trust the launcher, verifier and Git.

CHALKCUT_INPUT_RELEASE=<reviewed full commit>:<approved ER2c session SHA-256>
comes from the operator, never from the candidate. Both model pins are required.
Without an input pin the ordinary factory needs neither Git nor a source snapshot.
"""
from contextlib import ExitStack
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
from typing import Callable

from engine_lab.release_source import directory, read_file


@dataclass(frozen=True)
class InputSource:
    create: Callable
    valid_ids: Callable
    max_gap: float


def _sources(commit):
    here = Path(__file__).resolve().parent
    prefix = "apps/climb-analysis-engine/studio/"
    # In particular, a caller's GIT_DIR / GIT_WORK_TREE must not select another checkout.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env["GIT_NO_LAZY_FETCH"] = "1"

    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", "-C", here, *args], env=env,
                                       stderr=subprocess.PIPE)

    try:
        if git("rev-parse", "--show-prefix", "HEAD").splitlines() != [prefix.encode(), commit.encode()]:
            raise RuntimeError("Field source checkout does not match the approved commit")
        with ExitStack() as stack:
            root = directory(stack, here)
            buffers = {}
            for name in ("engine.py", "stickers.py"):
                data = read_file(root, name)
                if data != git("cat-file", "blob", f"{commit}:{prefix}{name}"):
                    raise RuntimeError(f"{name} differs from the approved commit")
                buffers[name] = data
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        raise RuntimeError("Cannot verify Field source against the approved commit") from exc
    return buffers


def select_input(engine_factory=None):
    pin = os.environ.get("CHALKCUT_INPUT_RELEASE")
    if pin is None:
        from .engine import Engine, MAX_OBSERVATION_GAP
        from .stickers import valid_sticker_ids
        return InputSource(engine_factory or Engine, valid_sticker_ids, MAX_OBSERVATION_GAP)
    if engine_factory is not None:
        raise RuntimeError("CHALKCUT_INPUT_RELEASE requires the verified factory")
    return select_release(pin)


def select_release(pin: str) -> InputSource:
    """Capture approved sources; create() verifies each new session before returning it."""
    if not re.fullmatch(r"[0-9a-fA-F]{40}:[0-9a-fA-F]{64}", pin):
        raise RuntimeError("CHALKCUT_INPUT_RELEASE requires commit:session SHA-256 and the verified factory")
    commit, session = pin.lower().split(":")
    buffers = _sources(commit)
    hashes = {name: sha256(data).hexdigest() for name, data in buffers.items()}

    def load(name):
        # No import cache, .pyc or second path lookup; functions keep these private globals.
        scope = {"__name__": f"{__package__}.{name[:-3]}", "__package__": __package__}
        exec(compile(buffers[name], name, "exec"), scope)
        return scope

    stickers, engine = load("stickers.py"), load("engine.py")

    def create():
        field = engine["Engine"](sticker_detector=stickers["printed_sticker_detector"], require_pinned_models=True)
        actual = field.session_sha256
        if actual != session:
            raise RuntimeError("Final inference session differs from the approved input release")
        record = dict(schema="chalkcut.field-input.v1", commit=commit, sources=hashes, session_sha256=actual)
        field._input_manifest = json.dumps(record, sort_keys=True, separators=(",", ":")).encode("ascii")
        return field

    return InputSource(create, stickers["valid_sticker_ids"], engine["MAX_OBSERVATION_GAP"])
