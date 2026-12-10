#!/usr/bin/env python3
"""A job that runs a model must not hold id-token: write (#4747, #4748 P0).

A model step reads untrusted text (issues, logs, PR bodies). A job that can also
mint an OIDC token gives an injected prompt a credential to ask for. So no job may
have both.

A job counts as running a model when a step either
  * `uses:` an anthropics/claude-code action, or
  * has a `run:` line that invokes the claude CLI in print mode (`claude -p`,
    `claude --print`) or runs `@anthropic-ai/claude-code` through npx.
Comments are not read: the workflow is parsed as YAML first, so a comment that
mentions `claude -p` cannot trip it and a real step cannot hide behind one.

A job holds id-token: write when its effective permissions say so: the job's own
`permissions` block if it has one, otherwise the workflow-level block. `write-all`
counts. An absent block does not grant id-token.

Known limit: a job that calls a reusable workflow (`uses:` at job level) is not
followed; the called file is checked on its own.

Usage: check-model-job-privileges.py <repo root>
Exit 0 clean, 1 on a violation, 2 when no workflow or no model job was found to check
(a check that saw nothing is not a pass).
"""

import re
import sys
from pathlib import Path

import yaml

ACTION_RE = re.compile(r"^anthropics/claude-code")
# claude as a command word (not part of a path, flag or package name), then any
# arguments, then -p or --print as a standalone token.
CLI_RE = re.compile(r"(?<![\w./@:-])claude\s+(?:\S+\s+)*?(?:-p|--print)(?=\s|$)")
NPX_RE = re.compile(r"@anthropic-ai/claude-code")


def has_id_token_write(perms) -> bool:
    if perms == "write-all":
        return True
    return isinstance(perms, dict) and perms.get("id-token") == "write"


def step_runs_model(step: dict) -> bool:
    uses = step.get("uses")
    if isinstance(uses, str) and ACTION_RE.match(uses):
        return True
    run = step.get("run")
    if isinstance(run, str):
        for line in run.splitlines():
            if line.lstrip().startswith("#"):
                continue
            if CLI_RE.search(line) or NPX_RE.search(line):
                return True
    return False


def check_file(path: Path) -> tuple[list[str], int]:
    """Return (violations, number of model jobs seen)."""
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(doc, dict):
        return [], 0
    workflow_perms = doc.get("permissions")
    problems = []
    model_jobs = 0
    for name, job in (doc.get("jobs") or {}).items():
        if not isinstance(job, dict):
            continue
        steps = job.get("steps") or []
        if not any(isinstance(s, dict) and step_runs_model(s) for s in steps):
            continue
        model_jobs += 1
        perms = job["permissions"] if "permissions" in job else workflow_perms
        if has_id_token_write(perms):
            problems.append(f"{path}: job '{name}' runs a model step and holds id-token: write")
    return problems, model_jobs


def main() -> int:
    root = Path(sys.argv[1]).resolve()
    files = sorted((root / ".github" / "workflows").glob("*.y*ml"))
    if not files:
        print(f"UNOBSERVABLE no workflow files under {root}/.github/workflows")
        return 2
    problems = []
    model_jobs = 0
    for f in files:
        found, seen = check_file(f)
        problems.extend(found)
        model_jobs += seen
    if model_jobs == 0:
        # A detector that sees no model job anywhere is blind, not clean.
        print(f"UNOBSERVABLE {len(files)} workflows parsed but no model job found; the detector is blind or the set moved")
        return 2
    if problems:
        for p in problems:
            print(f"FAIL: {p}")
        return 1
    print(f"OK model-job-privileges: {len(files)} workflows, {model_jobs} model jobs, none holds id-token: write")
    return 0


if __name__ == "__main__":
    sys.exit(main())
