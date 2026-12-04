#!/usr/bin/env python3
"""Decide whether a Dependabot PR's change to a release-please governed file
is a pure dependency range bump.

Used by .github/workflows/release-please-guard.yml. The guard blocks any edit
to a whole-file governed file (pyproject.toml carries `version = ... #
x-release-please-version`), so a Dependabot range bump in pyproject.toml used
to need the blanket `release-please-override` label, which skips the WHOLE
guard and keeps skipping after later commits. This script is the narrow
replacement: it is evaluated on every guard run against the PR's current head.

HEAD_SHA is always the PR head commit from the event payload
(github.event.pull_request.head.sha), never the checkout's HEAD: on a
pull_request event the checkout is GitHub's synthetic merge commit
(refs/pull/N/merge), which is not a commit of the PR.

Two subcommands, both exit 0 for "allowed" and 1 for "not allowed" (the reason
is printed on stdout; any error also exits 1, so a fault never clears a PR):

  dependency-only BASE_REV HEAD_SHA PATH
      PATH at HEAD_SHA versus PATH at BASE_REV (the merge base of the base
      branch and HEAD_SHA). Allowed only when every changed line is one quoted
      PEP 508 requirement with at least one version specifier, no changed line
      carries an x-release-please marker, and, parsed as TOML, the two files
      differ ONLY in the version specifiers of requirements that exist on both
      sides (same name, extras and environment marker, same count, same order,
      same array). Every requirement in every dependency array, on both sides,
      must parse completely: a name, optional extras, a specifier list where
      each item is a known operator followed by a valid PEP 440 version, and
      an optional marker. A URL or direct reference refuses. The parser is
      stdlib only and stricter than PEP 508 (no parenthesised specifiers, no
      `===`), because the guard job installs nothing.
      Only a file named pyproject.toml qualifies.

  commits COMMITS_JSON BASE_REV HEAD_SHA
      COMMITS_JSON is the body of GET /repos/{r}/pulls/{n}/commits. Allowed
      only when the last listed sha is HEAD_SHA, the set of shas equals
      `git rev-list BASE_REV..HEAD_SHA` (merge commits included, so a merge
      pushed onto the branch by a person is listed and checked like any other
      commit), and every commit is authored by dependabot[bot], committed by
      web-flow (the account GitHub signs Dependabot commits with) and has a
      verified signature. A commit pushed by anyone else fails this, whatever
      name or email it claims.
"""

from __future__ import annotations

import difflib
import json
import re
import subprocess
import sys
import tomllib
from pathlib import PurePosixPath

MARKER = "x-release-please"
BOT_LOGIN = "dependabot[bot]"
COMMITTER_LOGIN = "web-flow"
SHA = re.compile(r"^[0-9a-f]{40}$")

# A changed line must be exactly one double-quoted TOML string (no escapes),
# an optional trailing comma and an optional comment. What is inside the quotes
# is then parsed as a full requirement by parse_requirement.
QUOTED_LINE = re.compile(r'^\s*"([^"\\]*)"\s*,?\s*(#.*)?$')

# PEP 508 names: start and end with a letter or digit.
NAME = r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?"
REQ = re.compile(
    rf"^\s*(?P<name>{NAME})\s*"
    rf"(?:\[(?P<extras>[^\]]*)\])?\s*"
    r"(?P<specs>[^;]*?)\s*"
    r"(?:;(?P<marker>.*))?$"
)
EXTRA = re.compile(rf"^{NAME}$")

# PEP 440 version pieces (the public-version grammar `packaging` uses).
_PRE = r"(?:[-_.]?(?:a|b|c|rc|alpha|beta|pre|preview)[-_.]?[0-9]*)?"
_POST = r"(?:-[0-9]+|[-_.]?(?:post|rev|r)[-_.]?[0-9]*)?"
_DEV = r"(?:[-_.]?dev[-_.]?[0-9]*)?"
_LOCAL = r"(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?"
_RELEASE = r"v?(?:[0-9]+!)?[0-9]+(?:\.[0-9]+)*"
_RELEASE2 = r"v?(?:[0-9]+!)?[0-9]+(?:\.[0-9]+)+"  # ~= needs two release segments
_FULL = _RELEASE + _PRE + _POST + _DEV
# Per operator, as PEP 440 "Version specifiers" allows:
#   == and !=  a full version with an optional local label, or a release
#              prefix with a trailing .* (no pre, post, dev or local with .*)
#   ~=         at least two release segments, no local label, no .*
#   <= >= < >  no local label, no .*
# `===` (arbitrary equality) is refused outright.
SPECIFIER = re.compile(
    r"^(?:"
    rf"(?:==|!=)\s*(?:{_RELEASE}\.\*|{_FULL}{_LOCAL})"
    rf"|~=\s*{_RELEASE2}{_PRE}{_POST}{_DEV}"
    rf"|(?:<=|>=|<|>)\s*{_FULL}"
    r")$",
    re.IGNORECASE,
)


class Refused(Exception):
    pass


def git(*args: str) -> str:
    proc = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise Refused(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout


def head_commit(head_sha: str) -> str:
    """HEAD_SHA must be a full 40-hex sha naming a commit in this clone."""
    if not SHA.match(head_sha or ""):
        raise Refused(f"head sha {head_sha!r} is not a full 40-hex commit id")
    resolved = git("rev-parse", "--verify", f"{head_sha}^{{commit}}").strip()
    if resolved != head_sha:
        raise Refused(f"head sha {head_sha} resolves to {resolved}")
    return head_sha


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def parse_requirement(spec: object) -> tuple[str, tuple[str, ...], tuple[str, ...], str]:
    """(normalized name, normalized extras, specifiers, normalized marker).

    Refuses anything it cannot parse completely, including a URL or direct
    reference (`name @ url`), any specifier that is not a known operator plus a
    valid PEP 440 version, and a parenthesised specifier list."""
    if not isinstance(spec, str):
        raise Refused(f"requirement {spec!r} is not a string")
    if "@" in spec or "://" in spec:
        raise Refused(f"requirement {spec!r} is a URL or direct reference")
    m = REQ.match(spec)
    if not m:
        raise Refused(f"unparseable requirement {spec!r}")
    extras: tuple[str, ...] = ()
    if m.group("extras") is not None:
        items = [e.strip() for e in m.group("extras").split(",")]
        if items == [""]:
            items = []
        for e in items:
            if not EXTRA.match(e):
                raise Refused(f"requirement {spec!r}: bad extra {e!r}")
        extras = tuple(norm(e) for e in items)
    specs_text = m.group("specs")
    specifiers: tuple[str, ...] = ()
    if specs_text:
        parts = [p.strip() for p in specs_text.split(",")]
        for p in parts:
            if not SPECIFIER.match(p):
                raise Refused(
                    f"requirement {spec!r}: {p!r} is not an operator plus a valid version"
                )
        specifiers = tuple(re.sub(r"\s+", "", p) for p in parts)
    marker = m.group("marker")
    if marker is not None:
        marker = marker.strip()
        if not marker:
            raise Refused(f"requirement {spec!r}: empty environment marker")
    return norm(m.group("name")), extras, specifiers, marker or ""


def dependency_arrays(data: dict) -> dict[str, list]:
    arrays: dict[str, list] = {}
    project = data.get("project", {})
    arrays["project.dependencies"] = list(project.get("dependencies", []))
    for key, value in project.get("optional-dependencies", {}).items():
        arrays[f"project.optional-dependencies.{key}"] = list(value)
    for key, value in data.get("dependency-groups", {}).items():
        arrays[f"dependency-groups.{key}"] = list(value)
    return arrays


def strip_dependencies(data: dict) -> dict:
    """Deep copy of the parsed TOML with every dependency array removed."""
    rest = json.loads(json.dumps(data, default=str))
    project = rest.get("project", {})
    project.pop("dependencies", None)
    project.pop("optional-dependencies", None)
    rest.pop("dependency-groups", None)
    return rest


def compare_arrays(key: str, base_reqs: list, head_reqs: list) -> None:
    if len(base_reqs) != len(head_reqs):
        raise Refused(f"{key}: a dependency was added or removed")
    for b, h in zip(base_reqs, head_reqs):
        if not isinstance(b, str) or not isinstance(h, str):
            # dependency-groups may hold {include-group = "..."} tables: they
            # must be identical, never reinterpreted.
            if b != h:
                raise Refused(f"{key}: a non-string entry changed")
            continue
        bn, be, _, bm = parse_requirement(b)
        hn, he, hs, hm = parse_requirement(h)
        if bn != hn:
            raise Refused(f"{key}: {b!r} -> {h!r} renames or reorders a dependency")
        if be != he:
            raise Refused(f"{key}: {b!r} -> {h!r} changes the extras")
        if bm != hm:
            raise Refused(f"{key}: {b!r} -> {h!r} changes the environment marker")
        if b != h and not hs:
            raise Refused(f"{key}: {h!r} drops every version specifier")


def dependency_only(base_rev: str, head_sha: str, path: str) -> str:
    if PurePosixPath(path).name != "pyproject.toml":
        raise Refused(f"{path} is not a dependency manifest this rule covers")
    head_sha = head_commit(head_sha)
    base_text = git("show", f"{base_rev}:{path}")
    head_text = git("show", f"{head_sha}:{path}")
    if "x-release-please-start" in base_text or "x-release-please-start" in head_text:
        raise Refused("file carries an x-release-please block, refusing the exception")

    changed = [
        line[1:]
        for line in difflib.unified_diff(
            base_text.splitlines(), head_text.splitlines(), lineterm="", n=0
        )
        if line[:1] in "+-" and not line.startswith(("+++", "---"))
    ]
    if not changed:
        raise Refused("no changed lines found")
    for line in changed:
        if MARKER in line:
            raise Refused(f"changed line carries a release-please marker: {line.strip()}")
        m = QUOTED_LINE.match(line)
        if not m:
            raise Refused(f"changed line is not a dependency specifier: {line.strip()}")
        if not parse_requirement(m.group(1))[2]:
            raise Refused(f"changed line has no version specifier: {line.strip()}")

    try:
        base_data = tomllib.loads(base_text)
        head_data = tomllib.loads(head_text)
    except tomllib.TOMLDecodeError as exc:
        raise Refused(f"TOML does not parse: {exc}") from exc
    if strip_dependencies(base_data) != strip_dependencies(head_data):
        raise Refused("a value outside the dependency arrays changed")
    base_arrays, head_arrays = dependency_arrays(base_data), dependency_arrays(head_data)
    if base_arrays.keys() != head_arrays.keys():
        raise Refused("the set of dependency arrays changed")
    for key, base_reqs in base_arrays.items():
        compare_arrays(key, base_reqs, head_arrays[key])
    return f"{path}: {len(changed)} changed line(s), all dependency range bumps"


def commits(commits_json: str, base_rev: str, head_sha: str) -> str:
    head_sha = head_commit(head_sha)
    with open(commits_json, encoding="utf-8") as fh:
        listed = json.load(fh)
    if not isinstance(listed, list) or not listed or not all(isinstance(c, dict) for c in listed):
        raise Refused("commit list is empty or not a list of commits")
    if listed[-1].get("sha") != head_sha:
        raise Refused(
            f"last listed commit {str(listed[-1].get('sha'))[:10]} is not the PR head {head_sha[:10]}"
        )
    expected = set(git("rev-list", f"{base_rev}..{head_sha}").split())
    got = [c.get("sha") for c in listed]
    if len(got) != len(set(got)) or set(got) != expected:
        raise Refused("API commit list does not match git rev-list for the PR head")
    for c in listed:
        author = (c.get("author") or {}).get("login")
        committer = (c.get("committer") or {}).get("login")
        verified = ((c.get("commit") or {}).get("verification") or {}).get("verified")
        if author != BOT_LOGIN or committer != COMMITTER_LOGIN or verified is not True:
            raise Refused(
                f"commit {str(c.get('sha'))[:10]}: author={author} committer={committer} "
                f"verified={verified} (need {BOT_LOGIN} / {COMMITTER_LOGIN} / true)"
            )
    return f"{len(listed)} commit(s), all verified {BOT_LOGIN} commits, head {head_sha[:10]}"


def main(argv: list[str]) -> int:
    try:
        if len(argv) == 5 and argv[1] == "dependency-only":
            print(dependency_only(argv[2], argv[3], argv[4]))
        elif len(argv) == 5 and argv[1] == "commits":
            print(commits(argv[2], argv[3], argv[4]))
        else:
            print(__doc__)
            return 1
    except Refused as exc:
        print(f"not allowed: {exc}")
        return 1
    except (OSError, ValueError, TypeError, AttributeError) as exc:
        print(f"not allowed: {type(exc).__name__}: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
