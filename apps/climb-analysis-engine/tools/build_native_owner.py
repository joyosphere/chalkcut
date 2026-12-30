"""Developer-only: build a host-ABI extension for trusted internal callers."""
from pathlib import Path
import subprocess
import sys
import sysconfig

if len(sys.argv) != 2:
    sys.exit("usage: build_native_owner.py OUTPUT_DIR (decoder path belongs in reserve)")
dest = Path(sys.argv[1])
source = Path(__file__).resolve().parents[1] / "studio/_native_owner.c"
target = dest / ("_native_owner" + sysconfig.get_config_var("EXT_SUFFIX"))
flags = ["-bundle", "-undefined", "dynamic_lookup"] if sys.platform == "darwin" else ["-shared"]
subprocess.run(["cc", "-std=c11", "-fPIC", *flags, "-I" + sysconfig.get_path("include"),
                str(source), "-o", str(target)], check=True)
