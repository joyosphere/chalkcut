"""Inactive local contract: no OS protection provider, loader or launcher is supplied."""
from contextlib import contextmanager
from pathlib import Path
from threading import Lock

from . import _mov_record_install
from ._mov_release_record import _verified_record


@contextmanager
def approved_session(raw: bytes, *, expected_digest: str, expected_target: tuple[str, str, str],
                     expected_revision: str, acquire, consumer):
    """Yield only spawn(mov=..., display=...). All injected collaborators are trusted.

    acquire(root) denies or returns an explicit release callback. The provider owns
    protection until that call, even if references are lost: all path ancestors,
    mounts, file contents and other writers are covered. chmod is not a provider.
    load(path) explicitly initializes that extension in a fresh trusted interpreter;
    spawn(owner, path, mov, display) uses only that owner and executable, never a
    PATH/cache fallback. The consumer tracks even partial starts, does not reenter
    this session, and reap(owner) returns only after all work has stopped and joined.
    OS, interpreter, loader and dynamic dependencies are outside this byte check.
    """
    pins = dict(expected_digest=expected_digest, expected_target=expected_target,
                expected_revision=expected_revision)
    record = _verified_record(raw, **pins)
    if record is None:
        raise ValueError("unapproved release record")

    release = acquire(Path(record["root"]))
    if not callable(release):
        raise PermissionError("protected install unavailable")
    try:
        if not _mov_record_install.matches(raw, **pins):
            raise ValueError("unapproved installed pair")
        decoder = Path(record["decoder"])
        gate = Lock()
        owner = consumer.load(Path(record["extension"]))
        if owner is None:
            raise ValueError("loader returned no owner")
    except BaseException:
        release()
        raise

    active = True

    def spawn(*, mov, display):
        with gate:
            if not active:
                raise RuntimeError("approved session closed")
            consumer.spawn(owner, decoder, mov, display)

    try:
        yield spawn
    finally:
        with gate:
            active = False
        consumer.reap(owner)
        release()  # If reap fails, the provider must retain protection.
