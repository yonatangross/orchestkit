"""Exercise the actual doctor script with a working Node and disposable shims."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

CHECK = Path(__file__).resolve().parents[3] / "plugins/ork/skills/doctor/scripts/check-node.py"


def probe(path, expected, ok=False):
    result = subprocess.run([sys.executable, str(CHECK)], env={**os.environ, "PATH": path},
                            text=True, capture_output=True, timeout=6)
    assert result.returncode == (0 if ok else 1), result
    assert expected in result.stdout + result.stderr, result
    print("PASS", expected)


probe(os.environ["PATH"], "meets the guard version requirement", True)
with tempfile.TemporaryDirectory() as folder:
    probe(folder, "could not start")
    if os.name == "posix":
        shim = Path(folder) / "node"
        for body, expected in [
            ("exit 1", "exit code 1"),
            ("echo hello", "did not return a release version"),
            ("echo 15.14.0", "Node 16 or newer"),
            ("exec /bin/sleep 10", "within three seconds"),
        ]:
            shim.write_text("#!/bin/sh\n" + body + "\n")
            shim.chmod(0o700)
            probe(folder, expected)
