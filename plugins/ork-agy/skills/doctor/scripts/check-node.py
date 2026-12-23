"""Check the Node runtime available to the optional guards, including shims."""
import re
import subprocess
import sys


def check():
    try:
        result = subprocess.run(
            ["node", "-p", "process.versions.node"],
            stdin=subprocess.DEVNULL, capture_output=True, timeout=3, check=False,
        )
    except subprocess.TimeoutExpired:
        return "Node did not start within three seconds."
    except OSError:
        return "Node could not start on this PATH."
    if result.returncode:
        return f"Node startup failed with exit code {result.returncode}."
    value = result.stdout.strip()
    match = re.fullmatch(rb"(\d{1,3})\.\d+\.\d+", value)
    if not match:
        return "Node did not return a release version."
    if int(match[1]) < 16:
        return "The guards require Node 16 or newer."
    return None


if __name__ == "__main__":
    error = check()
    if error:
        sys.exit(error)
    print("Node started and meets the guard version requirement.")
