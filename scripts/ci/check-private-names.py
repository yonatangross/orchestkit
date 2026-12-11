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

Output is only the place of a hit, never its text, and never a path (a path is shown
as "file #N", N being its place in the changed-path list; a filename can hold a
newline or a workflow command, so no filename is ever printed):
    a private name was found at <place>

Exit 0 clean, 1 a name was found, 2 the check could not run (no digests, a git
failure, no base). A check that could not run prints "COULD NOT RUN: <fixed code>",
never exception text, and must never read as a pass.

With --stop-commands the output is wrapped in the runner's stop-commands marker with
a random token, so nothing printed in between can act as a workflow command.

--event FILE reads the title, body and branch from the event payload (the JSON file
named by GITHUB_EVENT_PATH). A workflow must use it instead of passing them through
step env or arguments, because the runner prints a step's env into the public log.

The CI job runs this script and the digest list from the BASE commit, against the
PR head as data (see .github/workflows/private-names.yml), so a PR cannot edit its
own check.

Usage:
    check-private-names.py --base REF [--head REF] [--repo DIR] [--hashes FILE]
                           [--event FILE | --title=TEXT --branch=NAME --body-file FILE]
                           [--stop-commands]
    check-private-names.py --tree REF [--repo DIR] [--hashes FILE]
"""

from __future__ import annotations

import argparse
import functools
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import unicodedata
from pathlib import Path

DIGEST = re.compile(r"^[0-9a-f]{64}$")
RUN = re.compile(r"[A-Za-z0-9]+")
CAMEL = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+")
LONG_RUN = 40
# A subresource-integrity hash (a lockfile's "integrity" value) is random base64; its
# "/" and "+" cut it into short runs that can spell a word by chance. It is skipped only
# as the integrity value of a lockfile entry, with the exact base64 length of
# its digest, and never in a path, title, branch, body or any other file.
_DIGEST_B64 = (
    r"(?:sha1-[A-Za-z0-9+/]{27}=|sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}"
    r"|sha512-[A-Za-z0-9+/]{86}==)"
)
# Each form is anchored at the start of the line, at field position. Only the digest value
# is cut out; the rest of the line is still scanned. A line that does not fit its format
# exactly (text inside another string, a comment, a key such as "integrity2", a malformed
# line) is scanned in full.
INTEGRITY_FORMS = {
    # package-lock.json, npm-shrinkwrap.json:  "integrity": "sha512-..."
    "json": re.compile(r'^(\s*"integrity"\s*:\s*")' + _DIGEST_B64 + r'(?=")'),
    # pnpm-lock.yaml:  resolution: {integrity: sha512-...}  (or the key on its own line)
    "yaml": re.compile(
        r"^(\s*(?:resolution:\s*\{\s*)?integrity:\s*)" + _DIGEST_B64 + r"(?=\s*(?:[,}]|$))"
    ),
    # yarn.lock:  integrity sha512-...
    "yarn": re.compile(r"^(\s*integrity\s+)" + _DIGEST_B64 + r"(?=\s*$)"),
    # bun.lock:  "name": ["name@1.0.0", "", { ... }, "sha512-..."],   (digest last on the line)
    "bun": re.compile(
        r'^(\s*"[^"]*": \["[^"]*@[^"]*", "[^"]*", \{.*\}, ")' + _DIGEST_B64 + r'(?="\],?$)'
    ),
}
LOCKFILES = {
    "package-lock.json": "json",
    "npm-shrinkwrap.json": "json",
    "pnpm-lock.yaml": "yaml",
    "yarn.lock": "yarn",
    "bun.lock": "bun",
}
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
    for run in RUN.findall(normalise(text)):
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

    def line_has_name(self, path: str, line: str) -> bool:
        form = LOCKFILES.get(path.rsplit("/", 1)[-1])
        if form:
            line = INTEGRITY_FORMS[form].sub(r"\1", line, count=1)
        return self.has_name(line)


def decode(data: bytes) -> str:
    return data.decode("utf-8", errors="replace")


class Git:
    def __init__(self, repo: str) -> None:
        self.base = ["git", "--literal-pathspecs", "-C", repo, "-c", "core.quotePath=false"]

    def run(self, *args: str | bytes) -> bytes:
        """Every argument goes to git as raw bytes: a path with an invalid UTF-8 byte must
        reach git unchanged, or git would look up a different path."""
        argv = [os.fsencode(a) for a in (*self.base, *args)]
        done = subprocess.run(argv, capture_output=True, check=False)
        if done.returncode != 0:
            raise RuntimeError("git failed")
        return done.stdout


def changed_paths(git: Git, span: str) -> list[tuple[bytes, bytes]]:
    """(old path, new path) as raw bytes for every added, copied, modified, renamed or
    type-changed path. Decode (with replacement) only to match words."""
    raw = git.run(
        "diff", "--name-status", "-z", "-M", "--no-ext-diff", "--diff-filter=ACMRT", span
    ).split(b"\0")
    out: list[tuple[bytes, bytes]] = []
    i = 0
    while i < len(raw) and raw[i]:
        status = raw[i].decode("ascii", errors="replace")
        if status[0] in "RC":
            old, new = raw[i + 1], raw[i + 2]
            i += 3
        else:
            old = new = raw[i + 1]
            i += 2
        out.append((old, new))
    return out


def added_lines(git: Git, span: str, old: bytes, new: bytes) -> list[tuple[int, str]]:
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


def label(index: int) -> str:
    return f"file #{index}"


def read_event(path: str) -> tuple[str, str, str]:
    """(title, body, branch) from the pull_request event payload."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    pr = data["pull_request"]
    return (pr.get("title") or "", pr.get("body") or "", pr["head"]["ref"] or "")


def scan_pr(args: argparse.Namespace, matcher: Matcher, git: Git) -> list[str]:
    hits: list[str] = []
    title, branch = args.title, args.branch
    body = decode(Path(args.body_file).read_bytes()) if args.body_file else ""
    if args.event:
        title, body, branch = read_event(args.event)
    if title and matcher.has_name(title):
        hits.append("pr-title:1")
    if branch and matcher.has_name(branch):
        hits.append("branch-name:1")
    if body:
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
        place = label(index)
        new_text = decode(new)
        if matcher.has_name(new_text) or (old != new and matcher.has_name(decode(old))):
            hits.append(f"{place}:0")
        for lineno, text in added_lines(git, span, old, new):
            if matcher.line_has_name(new_text, text):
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
            place = label(index)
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
                if matcher.line_has_name(path, line):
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
    parser.add_argument("--event", default="")
    parser.add_argument("--stop-commands", action="store_true")
    parser.add_argument("--hashes", default=str(Path(__file__).with_name("private-names.sha256")))
    args = parser.parse_args()
    token = secrets.token_hex(16)
    if args.stop_commands:
        print(f"::stop-commands::{token}", flush=True)
    try:
        return run_check(args)
    except Exception:  # noqa: BLE001 (any failure is a fixed code, never a traceback)
        print("COULD NOT RUN: internal-error", file=sys.stderr, flush=True)
        return 2
    finally:
        if args.stop_commands:
            print(f"::{token}::", flush=True)


def run_check(args: argparse.Namespace) -> int:
    if bool(args.base) == bool(args.tree):
        print("COULD NOT RUN: bad-arguments", file=sys.stderr)
        return 2

    try:
        matcher = Matcher(load_digests(Path(args.hashes)))
        git = Git(args.repo)
        hits = scan_tree(args, matcher, git) if args.tree else scan_pr(args, matcher, git)
    except RuntimeError:
        print("COULD NOT RUN: git-failed", file=sys.stderr)
        return 2
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print("COULD NOT RUN: bad-input", file=sys.stderr)
        return 2

    for place in dict.fromkeys(hits):
        print(f"a private name was found at {place}")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
