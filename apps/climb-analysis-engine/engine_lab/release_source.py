"""Seal only the listed Field Studio source (not models, media or a full release)."""
import argparse
from contextlib import ExitStack
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import stat
from uuid import uuid4
from zipfile import BadZipFile, ZipFile, ZipInfo

FILES = tuple("""FIELD-CONSOLE.md
Open Field Console.command
studio/__init__.py
studio/engine.py
studio/library.py
studio/media.py
studio/server.py
studio/service.py
studio/stickers.py
studio/test_engine.py
studio/static/app.css
studio/static/app.js
studio/static/index.html
studio/static/review.css
studio/static/review-timeline.js
studio/static/brand/chalkcut-wordmark.svg
studio/static/fonts/bodoni-moda.ttf
studio/static/fonts/syne.ttf
studio/static/fonts/martianmono.ttf
studio/static/fonts/bodoni-moda-OFL.txt
studio/static/fonts/syne-OFL.txt
studio/static/fonts/martianmono-OFL.txt""".splitlines())


def directory(stack, path, parent=None, forbidden=None):
    """Walk components by descriptor, never resolving a link or crossing into source."""
    for part in path.parts:
        if part == "..":
            raise ValueError("parent traversal is forbidden")
        parent = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        stack.callback(os.close, parent)
        if forbidden and os.path.samestat(os.fstat(parent), forbidden):
            raise ValueError("destination inside source")
    return parent


def read_file(parent, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(name, flags, dir_fd=parent), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("expected a regular, single-link file")
        return stream.read()


def pack(files):
    manifest = {name: sha256(data).hexdigest() for name, data in files.items()}
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        for name, data in sorted({**files, "manifest.json": json.dumps(manifest, sort_keys=True)}.items()):
            entry = ZipInfo(name)  # Fixed timestamp; never include host paths or mtimes.
            entry.external_attr = (0o100755 if name == "Open Field Console.command" else 0o100644) << 16
            archive.writestr(entry, data)
    return output.getvalue()


def seal(source, target):
    with ExitStack() as stack:
        root = directory(stack, source.absolute())
        dest = directory(stack, target.absolute().parent, forbidden=os.fstat(root))
        info = os.fstat(dest)
        if info.st_uid != os.geteuid() or info.st_mode & 0o022:
            raise ValueError("destination directory must be yours and not group/world writable")
        files = {}
        for name in FILES:
            with ExitStack() as parents:
                path = Path(name)
                files[name] = read_file(directory(parents, path.parent, root), path.name)
        data = pack(files)
        temp = ".seal-" + uuid4().hex
        fd = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=dest)
        stack.callback(os.unlink, temp, dir_fd=dest)
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.link(temp, target.name, src_dir_fd=dest, dst_dir_fd=dest, follow_symlinks=False)
    return sha256(data).hexdigest()


def verify(target, expected_id):
    with ExitStack() as stack:
        data = read_file(directory(stack, target.absolute().parent), target.name)
    if sha256(data).hexdigest() != expected_id:
        raise ValueError("archive SHA-256 differs from the pinned ID")
    with ZipFile(BytesIO(data)) as archive:
        if sorted(archive.namelist()) != sorted((*FILES, "manifest.json")):
            raise ValueError("unexpected, missing or duplicate member")
        if any(entry.compress_type != 0 for entry in archive.infolist()):
            raise ValueError("only uncompressed source snapshots are supported")
        # Rebuild from payload only. This also checks the manifest and all ZIP metadata.
        if pack({name: archive.read(name) for name in FILES}) != data:
            raise ValueError("noncanonical snapshot or manifest mismatch")
    return expected_id


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list")
    seal_cmd = commands.add_parser("seal")
    seal_cmd.add_argument("source")
    seal_cmd.add_argument("archive")
    check = commands.add_parser("verify")
    check.add_argument("archive")
    check.add_argument("expected_id")
    args = parser.parse_args()
    try:
        if args.command == "list":
            print(*FILES, sep="\n")
        elif args.command == "seal":
            print(seal(Path(args.source), Path(args.archive)))
        else:
            print(verify(Path(args.archive), args.expected_id))
    except (OSError, ValueError, BadZipFile) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
