"""Package one prebuilt extension offline. Supply the tag and digest from its trusted build."""
import argparse
import base64
import csv
import hashlib
import io
from pathlib import Path
import re
import zipfile


def validate(args, data):
    # This helper accepts a narrow subset of wheel identities, not general wheel tags.
    tag = re.fullmatch(r"cp(312|314)-cp\1-(linux_aarch64|macosx_[1-9][0-9]*_[0-9]+_arm64)", args.tag)
    if (not tag or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", args.name)
            or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))*", args.version)
            or not all(re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", part) for part in args.module.split("."))):
        raise ValueError("invalid wheel identity")
    if hashlib.sha256(data).hexdigest() != args.sha256:
        raise ValueError("SHA-256 does not match build digest")
    abi, platform = tag.groups()
    linux = platform == "linux_aarch64"
    suffix = "aarch64-linux-gnu.so" if linux else "darwin.so"
    if args.binary.name != f"{args.module.split('.')[-1]}.cpython-{abi}-{suffix}":
        raise ValueError("extension filename does not match module and target ABI")
    if linux:
        valid = len(data) >= 64 and data[:7] == b"\x7fELF\x02\x01\x01" and data[16:20] == b"\x03\x00\xb7\x00"
    else:
        # MH_MAGIC_64, CPU_TYPE_ARM64 and MH_BUNDLE, all little endian.
        valid = len(data) >= 32 and data[:8] == bytes.fromhex("cffaedfe0c000001") and data[12:16] == b"\x08\0\0\0"
    if not valid:
        raise ValueError("binary header does not match target architecture or extension format")


def pack(args):
    data = args.binary.read_bytes()
    validate(args, data)
    stem = f"{args.name.replace('-', '_')}-{args.version}"
    info = stem + ".dist-info/"
    member = "/".join([*args.module.split(".")[:-1], args.binary.name])
    members = {
        member: data,
        info + "METADATA": f"Metadata-Version: 2.1\nName: {args.name}\nVersion: {args.version}\n".encode(),
        info + "WHEEL": f"Wheel-Version: 1.0\nRoot-Is-Purelib: false\nTag: {args.tag}\n".encode(),
    }
    record = io.StringIO(newline="")
    writer = csv.writer(record)
    for name, payload in members.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(payload).digest()).decode().rstrip("=")
        writer.writerow((name, "sha256=" + digest, len(payload)))
    writer.writerow((info + "RECORD", "", ""))
    members[info + "RECORD"] = record.getvalue().encode()

    wheel = args.output / f"{stem}-{args.tag}.whl"
    with zipfile.ZipFile(wheel, "x") as archive:
        for name, payload in members.items():
            archive.writestr(zipfile.ZipInfo(name), payload)
    print(wheel.name, hashlib.sha256(wheel.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path, help="existing wheel output directory")
    for option in ("module", "name", "version", "tag", "sha256"):
        parser.add_argument("--" + option, required=True)
    args = parser.parse_args()
    try:
        pack(args)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
