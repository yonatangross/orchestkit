#!/usr/bin/env python3
"""Fail a pull request that introduces a private client codename.

This repository is public. A private name must not appear in it, so the check
holds only sha256 digests of lowercased words (scripts/ci/private-names.sha256),
never a name. It looks at the three things a PR adds: the added lines of its
diff (and the added paths), the PR title, and the branch name.

A text is cut into words (runs of letters and digits, and the camel-case parts of
a run up to 40 characters), each word is lowercased and hashed, and a word whose
digest is in the list is a hit. A long run is only checked whole, so a base64
hash cannot hit by chance.

Output is only the place of a hit, never its text:
    a private name was found at <file>:<line>

Exit 0 clean, 1 a name was found, 2 the check could not run (no digests, a git
failure, no base). A check that could not run must never read as a pass.

Usage:
    check-private-names.py --base origin/main [--title TEXT] [--branch NAME]
                           [--hashes FILE] [--head REF]
"""

from __future__ import annotations

import argparse
import hashlib
import re
import subprocess
import sys
from pathlib import Path

DIGEST = re.compile(r"^[0-9a-f]{64}$")
RUN = re.compile(r"[A-Za-z0-9]+")
CAMEL = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+")
LONG_RUN = 40
HUNK = re.compile(r"^@@ -\S+ \+(\d+)(?:,(\d+))? @@")


def load_digests(path: Path) -> set[str]:
    digests = set()
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if not DIGEST.match(line):
            raise ValueError(f"{path}: a line is not a sha256 digest")
        digests.add(line)
    if not digests:
        raise ValueError(f"{path}: no digests, the check would pass everything")
    return digests


def words(text: str) -> set[str]:
    found = set()
    for run in RUN.findall(text):
        found.add(run.lower())
        if len(run) <= LONG_RUN:
            found.update(part.lower() for part in CAMEL.findall(run))
    return found


def has_name(text: str, digests: set[str]) -> bool:
    return any(hashlib.sha256(w.encode()).hexdigest() in digests for w in words(text))


def git(*args: str) -> str:
    done = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    if done.returncode != 0:
        raise RuntimeError(f"git {args[0]} failed")
    return done.stdout


def added_lines(base: str, head: str) -> list[tuple[str, int, str]]:
    """Return (path, line number, text) for every added line, and (path, 0, path) per added path."""
    diff = git("diff", "--unified=0", "--no-color", "-M", "--no-ext-diff", f"{base}...{head}")
    out: list[tuple[str, int, str]] = []
    path, lineno = "", 0
    for line in diff.splitlines():
        if line.startswith("+++ "):
            target = line[4:]
            path = target[2:] if target.startswith("b/") else ""
            if path:
                out.append((path, 0, path))
            continue
        match = HUNK.match(line)
        if match:
            lineno = int(match.group(1))
            continue
        if line.startswith("+") and path:
            out.append((path, lineno, line[1:]))
            lineno += 1
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--title", default="")
    parser.add_argument("--branch", default="")
    parser.add_argument("--hashes", default=str(Path(__file__).with_name("private-names.sha256")))
    args = parser.parse_args()

    try:
        digests = load_digests(Path(args.hashes))
        lines = added_lines(args.base, args.head)
    except (OSError, ValueError, RuntimeError) as err:
        print(f"COULD NOT RUN: {err}", file=sys.stderr)
        return 2

    hits: list[str] = []
    if args.title and has_name(args.title, digests):
        hits.append("a private name was found at pr-title:1")
    if args.branch and has_name(args.branch, digests):
        hits.append("a private name was found at branch-name:1")
    seen = set()
    for path, lineno, text in lines:
        if (path, lineno) in seen:
            continue
        if has_name(text, digests):
            seen.add((path, lineno))
            hits.append(f"a private name was found at {path}:{lineno}")
    for hit in hits:
        print(hit)
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
