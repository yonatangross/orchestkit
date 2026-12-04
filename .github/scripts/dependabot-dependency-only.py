#!/usr/bin/env python3
"""Decide whether a Dependabot PR's change to a release-please governed file
is a pure dependency range bump.

Used by .github/workflows/release-please-guard.yml. The guard blocks any edit
to a whole-file governed file (pyproject.toml carries `version = ... #
x-release-please-version`), so a Dependabot range bump in pyproject.toml used
to need the blanket `release-please-override` label, which skips the WHOLE
guard and keeps skipping after later commits. This script is the narrow
replacement: it is evaluated on every guard run against the PR's current head.

Two subcommands, both exit 0 for "allowed" and 1 for "not allowed" (the reason
is printed on stdout; any error also exits 1, so a fault never clears a PR):

  dependency-only BASE_REV PATH
      PATH at HEAD versus PATH at BASE_REV (the merge base). Allowed only when
      every changed line is a PEP 508 requirement line with a version operator,
      no changed line carries an x-release-please marker, and, parsed as TOML,
      the two files differ ONLY in version specifiers of requirements that
      exist on both sides (same name, extras and environment marker, same
      count, same array). Only a file named pyproject.toml qualifies.

  commits COMMITS_JSON BASE_REV
      COMMITS_JSON is the body of GET /repos/{r}/pulls/{n}/commits. Allowed
      only when the set of shas equals `git rev-list BASE_REV..HEAD` and every
      commit is authored by dependabot[bot], committed by web-flow (the
      account GitHub signs Dependabot commits with) and has a verified
      signature. A commit pushed by anyone else fails this, whatever name or
      email it claims.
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

# One requirement per line, as Dependabot rewrites it: "name[extras]<op>spec",
# optional environment marker, optional trailing comma and comment. The version
# operator is mandatory, so `"claude"` (keywords) or a classifier never match.
SPEC_LINE = re.compile(
    r'^\s*"[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9._,\s-]+\])?\s*'
    r'(~=|===|==|!=|<=|>=|<|>)[^"]*"\s*,?\s*(#.*)?$'
)
REQ = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*([^;]*)(?:;(.*))?$")


class Refused(Exception):
    pass


def git(*args: str) -> str:
    proc = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise Refused(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def requirement_shape(spec: str) -> tuple[str, str, str]:
    """(normalized name, extras, environment marker): everything but the range."""
    m = REQ.match(spec)
    if not m:
        raise Refused(f"unparseable requirement {spec!r}")
    return norm(m.group(1)), re.sub(r"\s+", "", m.group(2) or ""), (m.group(4) or "").strip()


def dependency_arrays(data: dict) -> dict[str, list[str]]:
    arrays: dict[str, list[str]] = {}
    project = data.get("project", {})
    arrays["project.dependencies"] = list(project.get("dependencies", []))
    for key, value in project.get("optional-dependencies", {}).items():
        arrays[f"project.optional-dependencies.{key}"] = list(value)
    for key, value in data.get("dependency-groups", {}).items():
        arrays[f"dependency-groups.{key}"] = [v for v in value if isinstance(v, str)]
    return arrays


def strip_dependencies(data: dict) -> dict:
    """Deep copy of the parsed TOML with every dependency array removed."""
    rest = json.loads(json.dumps(data, default=str))
    project = rest.get("project", {})
    project.pop("dependencies", None)
    project.pop("optional-dependencies", None)
    rest.pop("dependency-groups", None)
    return rest


def dependency_only(base_rev: str, path: str) -> str:
    if PurePosixPath(path).name != "pyproject.toml":
        raise Refused(f"{path} is not a dependency manifest this rule covers")
    base_text = git("show", f"{base_rev}:{path}")
    head_text = git("show", f"HEAD:{path}")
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
        if not SPEC_LINE.match(line):
            raise Refused(f"changed line is not a dependency specifier: {line.strip()}")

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
        head_reqs = head_arrays[key]
        if [requirement_shape(r) for r in base_reqs] != [requirement_shape(r) for r in head_reqs]:
            raise Refused(f"{key}: a dependency was added, removed, renamed or re-marked")
    return f"{path}: {len(changed)} changed line(s), all dependency range bumps"


def commits(commits_json: str, base_rev: str) -> str:
    with open(commits_json, encoding="utf-8") as fh:
        listed = json.load(fh)
    if not isinstance(listed, list) or not listed:
        raise Refused("commit list is empty or not a list")
    expected = set(git("rev-list", f"{base_rev}..HEAD").split())
    got = {c.get("sha") for c in listed}
    if got != expected:
        raise Refused("API commit list does not match git rev-list for the PR")
    for c in listed:
        author = (c.get("author") or {}).get("login")
        committer = (c.get("committer") or {}).get("login")
        verified = ((c.get("commit") or {}).get("verification") or {}).get("verified")
        if author != BOT_LOGIN or committer != COMMITTER_LOGIN or verified is not True:
            raise Refused(
                f"commit {str(c.get('sha'))[:10]}: author={author} committer={committer} "
                f"verified={verified} (need {BOT_LOGIN} / {COMMITTER_LOGIN} / true)"
            )
    return f"{len(listed)} commit(s), all verified {BOT_LOGIN} commits"


def main(argv: list[str]) -> int:
    try:
        if len(argv) == 4 and argv[1] == "dependency-only":
            print(dependency_only(argv[2], argv[3]))
        elif len(argv) == 4 and argv[1] == "commits":
            print(commits(argv[2], argv[3]))
        else:
            print(__doc__)
            return 1
    except Refused as exc:
        print(f"not allowed: {exc}")
        return 1
    except (OSError, ValueError) as exc:
        print(f"not allowed: {type(exc).__name__}: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
