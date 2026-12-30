"""Offline integration check: python -IB check_prototype_wheel.py PUBLISHED_PROTOTYPE_DIR."""
import base64
import csv
import hashlib
import io
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import venv
import zipfile


HELPER = Path(__file__).resolve().parents[1] / "tools" / "pack_native_wheel.py"


def verify(root, tmp):
    wheels = {}
    runtime = "cp%d%d" % sys.version_info[:2]
    target = {"Darwin": "macosx_26_0_arm64", "Linux": "linux_aarch64"}[platform.system()]
    for row in (root / "SHA256SUMS").read_text().splitlines():
        digest, path = row.split()
        original = root / path
        if not original.name.endswith(f"-{target}.whl"):
            continue
        blob = original.read_bytes()
        assert hashlib.sha256(blob).hexdigest() == digest, original
        _, version, abi, abi_tag, plat = original.stem.split("-")
        tag = f"{abi}-{abi_tag}-{plat}"
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            member, = [n for n in archive.namelist() if n.endswith(".so")]
            assert Path(member).name == member
            binary = tmp / member
            binary.write_bytes(archive.read(member))
            record, = [n for n in archive.namelist() if n.endswith(".dist-info/RECORD")]
            rows = csv.reader(io.StringIO(archive.read(record).decode()))
            checksum, = [h for n, h, _ in rows if n == member]
            assert checksum.startswith("sha256=")
            expected = base64.urlsafe_b64decode(checksum[7:] + "==").hex()
        subprocess.run([sys.executable, "-IB", str(HELPER), str(binary), str(tmp),
                        "--module", "_isolated_owner", "--name", "repacked-probe", "--version", version,
                        "--tag", tag, "--sha256", expected], check=True)
        wheels[abi] = (tmp / f"repacked_probe-{version}-{tag}.whl", expected)

    assert set(wheels) == {"cp312", "cp314"}
    venv.EnvBuilder(with_pip=True, symlinks=True).create(tmp / "env")
    py = tmp / "env/bin/python"
    pip = [py, "-Im", "pip", "--isolated", "install", "--no-index", "--no-deps", "--no-cache-dir"]
    wrong = wheels["cp314" if runtime == "cp312" else "cp312"][0]
    rejected = subprocess.run([*pip, wrong], capture_output=True, text=True, cwd=tmp)
    assert rejected.returncode and "not a supported wheel" in rejected.stderr, rejected
    wheel, expected = wheels[runtime]
    subprocess.run([*pip, wheel], cwd=tmp, check=True)
    loaded = subprocess.check_output([py, "-IBc", "import _isolated_owner as m; print(m.__file__)"],
                                     cwd=tmp, text=True).strip()
    assert Path(loaded).resolve().is_relative_to(tmp / "env")
    assert hashlib.sha256(Path(loaded).read_bytes()).hexdigest() == expected
    print(f"verified: {target} {runtime} installed bytes {expected}; opposite ABI rejected")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as work:
        verify(Path(sys.argv[1]).resolve(), Path(work).resolve())
