#!/usr/bin/env python3
"""Fail a pull request that introduces a private client codename.

This repository is public. A private name must not appear in it, so the check
holds only sha256 digests of lowercased words (scripts/ci/private-names.sha256),
never a name. It reads the five things a PR adds: added and renamed PATHS, the
added lines of its diff, its commit messages, its title and body, and its branch
name. Or, with --tree, every path and every line of one commit (a whole-tree
audit).

A text is normalised (NFKC, and the invisible format characters such as zero-width
joiners and soft hyphens removed), cut into words (runs of letters and digits, and
the camel-case parts of a run up to 40 characters), each word is lowercased and
hashed, and a word whose digest is in the list is a hit. A long run is only
checked whole, so a base64 hash cannot hit by chance. Homoglyphs from other
alphabets are not folded.

Output is only the place of a hit, never its text, and never a path that holds a
name (that path is shown as "file #N", N being its place in the changed-path list):
    a private name was found at <place>

Exit 0 clean, 1 a name was found, 2 the check could not run (no digests, a git
failure, no base). A check that could not run must never read as a pass.

The CI job runs this script and the digest list from the BASE commit, against the
PR head as data (see .github/workflows/private-names.yml), so a PR cannot edit its
own check.

Usage:
    check-private-names.py --base REF [--head REF] [--repo DIR] [--hashes FILE]
                           [--title=TEXT] [--branch=NAME] [--body-file FILE]
    check-private-names.py --tree REF [--repo DIR] [--hashes FILE]
"""

from __future__ import annotations

import argparse
import functools
import hashlib
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

DIGEST = re.compile(r"^[0-9a-f]{64}$")
RUN = re.compile(r"[A-Za-z0-9]+")
CAMEL = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+")
LONG_RUN = 40
# A subresource-integrity hash (a lockfile's "integrity" value) is random base64; its
# "/" and "+" cut it into short runs that can spell a word by chance.
SRI = re.compile(r"sha(?:1|256|384|512)-[A-Za-z0-9+/=]{20,}")
HUNK = re.compile(rb"^@@ -\S+ \+(\d+)(?:,(\d+))? @@")


def load_digests(path: Path) -> frozenset[str]:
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
    return frozenset(digests)


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFKC", text)
    return "".join(ch for ch in text if unicodedata.category(ch) != "Cf")


def words(text: str) -> set[str]:
    found = set()
    for run in RUN.findall(SRI.sub(" ", normalise(text))):
        found.add(run.lower())
        if len(run) <= LONG_RUN:
            found.update(part.lower() for part in CAMEL.findall(run))
    return found


class Matcher:
    def __init__(self, digests: frozenset[str]) -> None:
        self.digests = digests
        self._word = functools.lru_cache(maxsize=None)(self._word_hit)

    def _word_hit(self, word: str) -> bool:
        return hashlib.sha256(word.encode()).hexdigest() in self.digests

    def has_name(self, text: str) -> bool:
        return any(self._word(w) for w in words(text))


def decode(data: bytes) -> str:
    return data.decode("utf-8", errors="replace")


class Git:
    def __init__(self, repo: str) -> None:
        self.base = ["git", "-C", repo, "-c", "core.quotePath=false"]

    def run(self, *args: str) -> bytes:
        done = subprocess.run([*self.base, *args], capture_output=True, check=False)
        if done.returncode != 0:
            raise RuntimeError(f"git {args[0]} failed")
        return done.stdout


def changed_paths(git: Git, span: str) -> list[tuple[str, str]]:
    """(old path, new path) for every added, copied, modified, renamed or type-changed path."""
    raw = git.run(
        "diff", "--name-status", "-z", "-M", "--no-ext-diff", "--diff-filter=ACMRT", span
    ).split(b"\0")
    out: list[tuple[str, str]] = []
    i = 0
    while i < len(raw) and raw[i]:
        status = raw[i].decode("ascii", errors="replace")
        if status[0] in "RC":
            old, new = decode(raw[i + 1]), decode(raw[i + 2])
            i += 3
        else:
            old = new = decode(raw[i + 1])
            i += 2
        out.append((old, new))
    return out


def added_lines(git: Git, span: str, old: str, new: str) -> list[tuple[int, str]]:
    """Added lines of one path. Every line after the first hunk header that starts with
    '+' is content, so a content line that reads like a file header cannot blind it."""
    paths = [new] if old == new else [old, new]
    diff = git.run("diff", "--unified=0", "--no-color", "--no-ext-diff", "-M", span, "--", *paths)
    out: list[tuple[int, str]] = []
    lineno = 0
    in_hunk = False
    for line in diff.split(b"\n"):
        match = HUNK.match(line)
        if match:
            lineno = int(match.group(1))
            in_hunk = True
            continue
        if in_hunk and line.startswith(b"+"):
            out.append((lineno, decode(line[1:])))
            lineno += 1
    return out


def label(matcher: Matcher, path: str, index: int) -> str:
    return f"file #{index}" if matcher.has_name(path) else path


def scan_pr(args: argparse.Namespace, matcher: Matcher, git: Git) -> list[str]:
    hits: list[str] = []
    if args.title and matcher.has_name(args.title):
        hits.append("pr-title:1")
    if args.branch and matcher.has_name(args.branch):
        hits.append("branch-name:1")
    if args.body_file:
        body = decode(Path(args.body_file).read_bytes())
        hits.extend(
            f"pr-body:{n}" for n, line in enumerate(body.splitlines(), 1) if matcher.has_name(line)
        )

    messages = git.run("log", "-z", "--format=%B", f"{args.base}..{args.head}").split(b"\0")
    for index, message in enumerate((m for m in messages if m.strip()), 1):
        for n, line in enumerate(decode(message).splitlines(), 1):
            if matcher.has_name(line):
                hits.append(f"commit #{index}:{n}")

    span = f"{args.base}...{args.head}"
    for index, (old, new) in enumerate(changed_paths(git, span), 1):
        place = label(matcher, new, index)
        if matcher.has_name(new) or (old != new and matcher.has_name(old)):
            hits.append(f"{place}:0")
        for lineno, text in added_lines(git, span, old, new):
            if matcher.has_name(text):
                hits.append(f"{place}:{lineno}")
    return hits


def scan_tree(args: argparse.Namespace, matcher: Matcher, git: Git) -> list[str]:
    listing = git.run("ls-tree", "-r", "-z", args.tree).split(b"\0")
    entries = []
    for item in listing:
        if not item:
            continue
        meta, _, path = item.partition(b"\t")
        kind, oid = meta.decode().split()[1:]
        entries.append((decode(path), kind, oid))
    hits: list[str] = []
    proc = subprocess.Popen(
        [*git.base, "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    )
    assert proc.stdin is not None and proc.stdout is not None
    try:
        for index, (path, kind, oid) in enumerate(entries, 1):
            place = label(matcher, path, index)
            if matcher.has_name(path):
                hits.append(f"{place}:0")
            if kind != "blob":
                continue
            proc.stdin.write(f"{oid}\n".encode())
            proc.stdin.flush()
            header = proc.stdout.readline().split()
            if len(header) != 3:
                raise RuntimeError("git cat-file failed")
            data = proc.stdout.read(int(header[2]))
            proc.stdout.read(1)
            for n, line in enumerate(decode(data).splitlines(), 1):
                if matcher.has_name(line):
                    hits.append(f"{place}:{n}")
    finally:
        proc.stdin.close()
        proc.wait()
    return hits


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--tree")
    parser.add_argument("--repo", default=".")
    parser.add_argument("--title", default="")
    parser.add_argument("--branch", default="")
    parser.add_argument("--body-file", default="")
    parser.add_argument("--hashes", default=str(Path(__file__).with_name("private-names.sha256")))
    args = parser.parse_args()
    if bool(args.base) == bool(args.tree):
        print("COULD NOT RUN: give exactly one of --base and --tree", file=sys.stderr)
        return 2

    try:
        matcher = Matcher(load_digests(Path(args.hashes)))
        git = Git(args.repo)
        hits = scan_tree(args, matcher, git) if args.tree else scan_pr(args, matcher, git)
    except (OSError, ValueError, RuntimeError) as err:
        print(f"COULD NOT RUN: {err}", file=sys.stderr)
        return 2

    for place in dict.fromkeys(hits):
        print(f"a private name was found at {place}")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
