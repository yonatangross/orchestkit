"""Reject chat client names in tracked source and shipped plugins."""

import os
import re
import subprocess
import sys

CLIENT_NAME = re.compile(rb"\b(t3_[A-Za-z0-9_]+|send_to_user|delegate_task|mcp__t3-code__[A-Za-z0-9_]+)\b|T3 Code")


def main() -> int:
    # Scoping by directory leaves branch handling in scripts/ci and tests/unit exempt.
    paths = subprocess.check_output(["git", "ls-files", "-z", "--", "src/", "plugins/"])
    failed = False
    for path in paths.split(b"\0"):
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        with open(path, "rb") as source:
            for number, line in enumerate(source, 1):
                for match in CLIENT_NAME.finditer(line):
                    print(f"{os.fsdecode(path)}:{number}:{match[0].decode('ascii')}")
                    failed = True
    if not failed:
        print("No client-only names in tracked src/ or plugins/ files.")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
