#!/usr/bin/env python3
"""Behaviour of the lean-ci wiring, not the text of it.

Runs the real step scripts and evaluates the real `if:` expressions parsed from
the workflows, so a comment that keeps the old text, or an extra `&& false`,
cannot pass. Usage: check-lean-ci-wiring.py <repo root>. Exit 0 clean, 1 otherwise.
"""

import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from functools import cache
from itertools import product
from pathlib import Path

import yaml

root = Path(sys.argv[1]).resolve()
tmp = Path(tempfile.mkdtemp())
# Nothing from the runner's GitHub variables leaks into the scripts under test;
# TMPDIR stays so their mktemp templates resolve.
BASE_ENV = {"PATH": os.environ["PATH"], "TMPDIR": str(tmp)}
fails = 0
passes = 0


def check(cond: bool, msg: str) -> None:
    global fails, passes
    if cond:
        passes += 1
        print(f"  PASS: {msg}")
    else:
        fails += 1
        print(f"  FAIL: {msg}")


@cache
def workflow(path: Path) -> dict:
    # The release and required-check scans inspect the same immutable files.
    return yaml.safe_load(path.read_text())


def jobs(name: str) -> dict:
    return workflow(root / ".github/workflows" / name)["jobs"]


def step(job: dict, key: str, value: str) -> dict:
    for s in job["steps"]:
        if s.get(key) == value:
            return s
    raise SystemExit(f"  FAIL: no step with {key}={value}")


def evaluate(expr: str, values: dict[str, str]) -> bool:
    """Evaluate the subset of GitHub expressions these workflows use."""
    text = expr.strip()
    if text.startswith("${{"):
        text = text[3:-2]
    text = text.replace("!cancelled()", " True ").replace("always()", " True ")
    text = re.sub(
        r"(?:needs|steps|github)\.[A-Za-z0-9_.-]+",
        lambda m: repr(values.get(m.group(0), "")),
        text,
    )
    text = text.replace("&&", " and ").replace("||", " or ")
    text = re.sub(r"!(?!=)", " not ", text)
    return bool(walk(ast.parse(text.strip(), mode="eval").body))


def walk(node: ast.expr) -> object:
    """and / or / not / == / != over strings and booleans. Anything else raises."""
    if isinstance(node, ast.BoolOp):
        parts = [bool(walk(v)) for v in node.values]
        return all(parts) if isinstance(node.op, ast.And) else any(parts)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return not walk(node.operand)
    if isinstance(node, ast.Compare) and len(node.ops) == 1:
        left, right = walk(node.left), walk(node.comparators[0])
        if isinstance(node.ops[0], ast.Eq):
            return left == right
        if isinstance(node.ops[0], ast.NotEq):
            return left != right
    if isinstance(node, ast.Constant):
        return node.value
    # GitHub spells the booleans in lower case.
    if isinstance(node, ast.Name) and node.id in ("true", "false", "True", "False"):
        return node.id.lower() == "true"
    raise SystemExit(f"  FAIL: unsupported expression: {ast.dump(node)}")


def run(script: str, env: dict[str, str], path_prefix: Path | None = None) -> tuple[int, str]:
    full = {**BASE_ENV, **env}
    if path_prefix:
        full["PATH"] = f"{path_prefix}:{full['PATH']}"
    done = subprocess.run(["bash", "-c", script], env=full, cwd=tmp, capture_output=True, text=True)
    return done.returncode, done.stdout


def fake_gh(body: str) -> Path:
    d = Path(tempfile.mkdtemp(dir=tmp))
    (d / "gh").write_text(f"#!/usr/bin/env bash\n{body}\n")
    (d / "gh").chmod(0o755)
    return d


# 1. Which gates actually run, per kind of run -------------------------------
ci = jobs("ci.yml")


def scope(event: str, head: str, files: str) -> dict[str, str]:
    listing = tmp / "files"
    listing.write_text(files + "\n")
    done = subprocess.run(
        ["bash", str(root / "scripts/ci/heavy-scope.sh")],
        env={
            **BASE_ENV,
            "EVENT_NAME": event,
            "HEAD_REF": head,
            "HEAVY_SCOPE_FILES": str(listing),
        },
        capture_output=True,
        text=True,
        check=True,
    )
    return dict(line.split("=", 1) for line in done.stdout.split())


def simulate(out: dict[str, str], release: bool, scope_result: str = "success") -> dict[str, str]:
    v = {
        "github.event_name": "pull_request",
        "needs.rp-gate.result": "success",
        "needs.rp-gate.outputs.skip": "true" if release else "false",
        "needs.build-plugins.result": "success",
        "needs.security-tests.result": "success",
        "needs.heavy-scope.result": scope_result,
        "needs.heavy-scope.outputs.deps": out["deps"] if scope_result == "success" else "",
        "needs.heavy-scope.outputs.hooks": out["hooks"] if scope_result == "success" else "",
    }
    unit = "success" if evaluate(ci["unit-tests"]["if"], v) else "skipped"
    v["needs.unit-tests.result"] = unit
    v["needs.security-audit.result"] = (
        "success" if evaluate(ci["security-audit"]["if"], v) else "skipped"
    )
    v["needs.coverage-report.result"] = (
        "success" if evaluate(ci["coverage-report"]["if"], v) else "skipped"
    )
    return v


RELEASE = scope("pull_request", "release-please--branches--main", "CHANGELOG.md")
# The files endpoint truncates at 3000: such a list cannot clear a gate.
full_page = "\n".join(f"docs/f{i}.md" for i in range(3000))
check(
    set(scope("pull_request", "fix/big", full_page).values()) == {"true"},
    "a 3000-file list owes all",
)
CASES = [
    ("release PR", simulate(RELEASE, True), "success", "success"),
    (
        "dependency PR",
        simulate(scope("pull_request", "fix/d", "package-lock.json"), False),
        "success",
        "skipped",
    ),
    ("docs PR", simulate(scope("pull_request", "fix/r", "README.md"), False), "skipped", "skipped"),
    ("nightly", simulate(scope("schedule", "", "x"), False), "success", "success"),
    ("scope job failed", simulate(RELEASE, False, "failure"), "success", "success"),
]
for label, v, audit, cov in CASES:
    got = (v["needs.security-audit.result"], v["needs.coverage-report.result"])
    check(got == (audit, cov), f"{label}: audit {audit}, coverage {cov} (got {got[0]}, {got[1]})")

# 2. CI Summary, executed ----------------------------------------------------
summary = ci["summary"]["steps"][0]["run"]


def summary_rc(values: dict[str, str], **override: str) -> int:
    v = {**values, **{k.replace("__", "."): x for k, x in override.items()}}

    env = {}
    for name, expr in ci["summary"]["steps"][0]["env"].items():
        key = expr.strip()[3:-2].strip()
        env[name] = v.get(key, "success" if key.endswith(".result") else "false")
    return run(summary, env)[0]


rel = CASES[0][1]
dep = CASES[1][1]
check(summary_rc(rel) == 0, "summary green on a healthy release PR")
check(
    summary_rc(rel, **{"needs__coverage-report__result": "skipped"}) == 1,
    "summary red when owed coverage was skipped",
)
check(
    summary_rc(dep, **{"needs__security-audit__result": "skipped"}) == 1,
    "summary red when owed audit was skipped",
)
check(
    summary_rc(dep, **{"needs__mods-validation__result": "failure"}) == 1,
    "summary red when Mods fails",
)
check(
    summary_rc(dep, **{"needs__playground-check__result": "failure"}) == 1,
    "summary red when PR Playground fails",
)
check(
    summary_rc(dep, **{"needs__heavy-scope__result": "failure"}) == 1,
    "summary red when scope was not decided",
)

check(
    summary_rc(dep, **{"needs__secret-scanning__result": "skipped"}) == 1,
    "summary red when Secret Scanning was skipped",
)
check(
    summary_rc(dep, **{"needs__secret-scanning__result": "failure"}) == 1,
    "summary red when Secret Scanning failed",
)
for needs_name, label in (
    ("security-tests", "Security Tests"),
    ("mods-validation", "Mods"),
    ("build-plugins", "Build"),
    ("lint", "Lint"),
    ("compliance-tests", "Compliance Tests"),
    ("agent-skill-tests", "Agents & Skills"),
    ("manifest-schema-tests", "Manifests & Schemas"),
    ("build-ci-tests", "Build, CI, Worktree & External"),
):
    check(
        summary_rc(dep, **{f"needs__{needs_name}__result": "skipped"}) == 1,
        f"summary red when {label} (no scope condition) was skipped",
    )
check(
    summary_rc(dep, **{"needs__heavy-scope__outputs__deps": 'x"; exit 0; "'}) == 1,
    "summary red on a scope output that is not true or false",
)

# A skip is allowed only where the scope says so: the release-please diff gate
# succeeded and printed skip=true. Anywhere else the suites below must have run.
for needs_name, label in (
    ("unit-tests", "Unit Tests"),
    ("hook-typescript-tests", "TypeScript Tests"),
    ("integration-tests", "Integration Tests"),
    ("performance-tests", "Performance Tests"),
    ("eval-static", "Static Analysis Pipeline"),
    ("system-tests", "System Tests"),
    ("playground-check", "PR Playground"),
):
    skipped = {f"needs__{needs_name}__result": "skipped"}
    check(summary_rc(dep, **skipped) == 1, f"summary red when {label} is skipped on a normal PR")
    check(
        summary_rc(rel, **skipped) == 0,
        f"summary green when {label} is skipped on a release PR whose gate said skip",
    )
    check(
        summary_rc(rel, **skipped, **{"needs__rp-gate__result": "failure"}) == 1,
        f"summary red when {label} is skipped and the gate did not succeed",
    )
    check(
        summary_rc(rel, **skipped, **{"needs__rp-gate__outputs__skip": ""}) == 1,
        f"summary red when {label} is skipped and the gate printed no skip",
    )
check(
    summary_rc(dep, **{"needs__playground-check__result": "skipped"}, github__event_name="push") == 0,
    "summary green when PR Playground is skipped on a push (it only runs on pull requests)",
)
check(
    summary_rc(dep, **{"needs__unit-tests__result": "skipped"}, github__event_name="push") == 1,
    "summary red when Unit Tests is skipped on a push (the gate does not apply)",
)

# CI Summary is to become the only required check for ci.yml, so its contents
# are pinned: every job's result is in the loop, it always runs, and a failed
# or cancelled job turns it red.
top = ci["summary"]
check(str(top.get("if")) == "always()", "CI Summary always runs")
check(all("if" not in s for s in top["steps"]), "no CI Summary step can be skipped")
variables = {
    expr.strip()[3:-2].strip().removeprefix("needs.").removesuffix(".result"): name
    for name, expr in top["steps"][0]["env"].items()
    if expr.strip()[3:-2].strip().endswith(".result")
}
loop = re.search(r"^\s*RESULTS=\(([^)]*)\)\s*$", summary, re.M)
listed = set(loop.group(1).split()) if loop else set()
wanted = {
    variables.get(job, f"<no env for {job}>")
    for job in top["needs"]
    if job not in ("rp-gate", "heavy-scope")
}
check(listed == wanted, f"the result loop holds every job (missing {sorted(wanted - listed)})")
check(
    {"SECRET_SCAN", "SECURITY_TESTS"} <= listed, "the loop holds Secret Scanning and Security Tests"
)
healthy = CASES[3][1]
for job in top["needs"]:
    for outcome in ("failure", "cancelled"):
        check(
            summary_rc(healthy, **{f"needs__{job}__result": outcome}) == 1,
            f"summary red when {job} ends {outcome}",
        )

# Summary sees one aggregate result. A missing matrix leg could otherwise
# turn that result green while silently dropping half the CI tests.
split = ci["build-ci-tests"]
check(
    (split.get("strategy") or {}).get("matrix") == {"shard": [1, 2]},
    "both CI shards run exactly once",
)


# Pin the whole run block, including wrappers. Finding the command in a
# comment or before a successful final command does not prove the suite gates CI.
def commands(step: dict) -> tuple[str, ...]:
    return tuple(line.strip() for line in str(step.get("run", "")).strip().splitlines())


def exact_run(label: str, steps: list[dict], expected: tuple[str, ...]) -> list[dict]:
    matches = [s for s in steps if commands(s) == expected]
    message = f"{label}: run block must match exactly once"
    if len(matches) != 1:
        found = [commands(s) for s in steps if "run" in s]
        message += f", expected {expected!r}, found {found!r}"
    check(len(matches) == 1, message)
    return matches


PINNED = "node tests/ci/test-pinned-gates.mjs"
CI_RUN = (
    'bash scripts/ci/ratchet-run.sh "CI Meta" bash scripts/ci/run-tests.sh tests/ci '
    '--verbose --ci-shard "$SHARD" "$PINNED_GATES_OUTCOME"',
)
BUILD_WORKTREE = (
    "bash scripts/ci/ratchet-run.sh Build bash scripts/ci/run-tests.sh tests/build --verbose",
    "bash scripts/ci/ratchet-run.sh Worktree bash scripts/ci/run-tests.sh tests/worktree --verbose",
)
EXTERNAL = (
    'bash scripts/ci/ratchet-run.sh "External Installation" bash scripts/ci/run-tests.sh tests/external --verbose',
)
# Keep the occurrence check too: a second, differently wrapped invocation
# must not slip onto another shard alongside the expected one.
for command, expected, condition in (
    (PINNED, (PINNED,), "matrix.shard == 1"),
    ("run-tests.sh tests/build ", BUILD_WORKTREE, "matrix.shard == 1"),
    ("run-tests.sh tests/worktree ", BUILD_WORKTREE, "matrix.shard == 1"),
    ("run-tests.sh tests/external ", EXTERNAL, "matrix.shard == 2"),
    ("run-tests.sh tests/ci ", CI_RUN, None),
):
    matches = [s for s in split["steps"] if command in str(s.get("run", ""))]
    if len(matches) != 1:
        check(False, f"{command.strip()}: expected one invocation, found {len(matches)}")
    runners = exact_run(command.strip(), matches or split["steps"], expected)
    if len(runners) != 1 or len(matches) != 1:
        continue
    check(
        "if" not in matches[0] if condition is None else matches[0].get("if") == condition,
        f"{command.strip()} runs on {condition or 'both shards without a condition'}",
    )

# Every heavy gate: wired, running its tool, and not allowed to fail softly.
PROJECT_DIR = 'export CLAUDE_PROJECT_DIR="${{ github.workspace }}"'
AGENT_RUNS = {
    label: (
        PROJECT_DIR,
        f"bash scripts/ci/ratchet-run.sh {label} bash scripts/ci/run-tests.sh tests/{label.lower()} --verbose",
    )
    for label in ("Agents", "Skills", "Subagents")
}
GATES = {
    "build-ci-tests": CI_RUN,
    "security-audit": ("bash .github/scripts/audit-gate.sh",),
    "security-tests": (
        PROJECT_DIR,
        "bash scripts/ci/ratchet-run.sh Security bash scripts/ci/run-tests.sh tests/security --verbose",
    ),
    "coverage-report": ("npx vitest run --coverage",),
}
for name in (*GATES, "secret-scanning", "agent-skill-tests"):
    job = ci[name]
    if name == "secret-scanning":
        runners = [
            s for s in job["steps"]
            if str(s.get("uses", "")).startswith("gitleaks/gitleaks-action@")
        ]
        check(len(runners) == 1, f"{name}: runs the expected gate exactly once")
    elif name in GATES:
        exact_run(name, job["steps"], GATES[name])
    # The three agent-skill-tests blocks are checked together in section 3.
    soft = [s.get("name", "step") for s in [job, *job["steps"]] if s.get("continue-on-error")]
    check(not soft, f"{name}: no continue-on-error")
    check(name in ci["summary"]["needs"], f"{name}: CI Summary waits for it")
for name, tool in (
    ("secret-scanning", "gitleaks/gitleaks-action@"),
    ("security-tests", "bash scripts/ci/run-tests.sh tests/security"),
):
    runners = [
        s for s in ci[name]["steps"] if tool in str(s.get("uses", "")) + str(s.get("run", ""))
    ]
    check(
        "if" not in ci[name] and bool(runners) and all("if" not in s for s in runners),
        f"{name}: no pull_request skip, on the job or on the step that runs it",
    )
check(
    all("if" not in s for s in ci["secret-scanning"]["steps"]),
    "secret-scanning: no step can be skipped",
)
for label, job in [("CI Summary", ci["summary"])] + [
    (f"{wf}:{key}", job)
    for wf in ("release-please.yml", "weekly-release.yml")
    for key, job in jobs(wf).items()
]:
    inline = [s.get("name", "step") for s in job["steps"] if "${{" in str(s.get("run", ""))]
    check(not inline, f"{label}: no expression inside run (found {inline})")

# Release jobs run on main only, whatever ref a dispatch names.
for wf in ("release-please.yml", "weekly-release.yml"):
    for key, job in jobs(wf).items():
        cond = job.get("if", "true")
        if (wf, key) == ("weekly-release.yml", "validate"):
            # No job-level if: its step runs on any ref and fails red off main,
            # so an off-main dispatch is an error and never a silent skip.
            check(cond == "true", "weekly-release.yml:validate runs on every ref")
            continue
        for ref, runs in (
            ("refs/heads/main", True),
            ("refs/heads/topic", False),
            ("refs/tags/v1", False),
        ):
            check(
                evaluate(cond, {"github.ref": ref}) == runs and "()" not in cond,
                f"{wf}:{key} {'runs' if runs else 'is skipped'} on {ref}",
            )
checkout = next(
    s
    for s in jobs("release-please.yml")["release-please"]["steps"]
    if "actions/checkout@" in str(s.get("uses", ""))
)
check(checkout["with"].get("ref") == "refs/heads/main", "the engine checks out main")

# 3. Warnings ratchet step ---------------------------------------------------
# Since the per-job ratchet (#5670) the Agents & Skills job holds each category to
# its own line on every PR, with no scope condition, and no job re-runs the full suite.
agents_steps = ci["agent-skill-tests"]["steps"]
for label, expected in AGENT_RUNS.items():
    runners = exact_run(label, agents_steps, expected)
    if len(runners) == 1:
        check("if" not in runners[0], f"{label}: the matched step must have no if")
check(
    not any(
        "tests/run-all-tests.sh" in str(s.get("run", ""))
        for j in ci.values()
        for s in j.get("steps", [])
    ),
    "no job re-runs the full suite",
)
check("if" not in ci["agent-skill-tests"], "Agents & Skills has no scope condition")

# 4. Who may open a release PR -----------------------------------------------
ACTION = "googleapis/release-please-action@"
openers = []
for wf in sorted((root / ".github/workflows").glob("*.yml")):
    for job_name, job in (workflow(wf).get("jobs") or {}).items():
        for s in job.get("steps") or []:
            if str(s.get("uses", "")).startswith(ACTION):
                if (
                    str(s.get("with", {}).get("skip-github-pull-request", "false")).lower()
                    != "true"
                ):
                    openers.append(f"{wf.name}:{job_name}")
check(
    openers == ["weekly-release.yml:open"],
    f"only the train can open a release PR (found {openers})",
)

engine = jobs("release-please.yml")["release-please"]
# The rebuild also reads the outcome of the Setup Bun step (Codex SHOULD on #5728), so the
# evaluation supplies it: on the scenarios below every earlier step succeeded.
SETUP_OK = {"steps.setup-bun.outcome": "success"}
for name in (
    "Refresh CHANGELOG-derived files on the release PR",
    "Setup Node.js for the bundle rebuild",
    "Setup Bun for the bundle rebuild",
    "Rebuild hook bundles on the release PR",
):
    cond = step(engine, "name", name).get("if", "true")
    check(not evaluate(cond, {"github.event_name": "push", **SETUP_OK}), f"a push does not run: {name}")
    check(evaluate(cond, {"github.event_name": "workflow_dispatch", **SETUP_OK}), f"a dispatch runs: {name}")

# A failed or skipped Setup Bun must stop the rebuild: another bun on PATH could otherwise
# build and push the bundles. The failed setup step already fails the job, so this is never silent.
rebuild_cond = step(engine, "name", "Rebuild hook bundles on the release PR").get("if", "true")
for bad_outcome in ("failure", "skipped", "cancelled"):
    check(
        not evaluate(
            rebuild_cond,
            {"github.event_name": "workflow_dispatch", "steps.setup-bun.outcome": bad_outcome},
        ),
        f"a dispatch whose Setup Bun {bad_outcome} does not rebuild",
    )

# 5. The weekly train --------------------------------------------------------
train_doc = workflow(root / ".github/workflows/weekly-release.yml")
check(
    set(train_doc[True]) == {"schedule", "workflow_dispatch"}, "the train has exactly two triggers"
)
train = train_doc["jobs"]
check(
    train["open"].get("needs") == "validate" and "()" not in train["open"].get("if", ""),
    "a rejected trigger skips `open`",
)
check("secrets." not in yaml.safe_dump(train["validate"]), "validation holds no secret")
validate = train["validate"]["steps"][0]["run"]


def accepted(event: str, reason: str, ref: str = "refs/heads/main") -> bool:
    env = {
        "EVENT_NAME": event,
        "HOTFIX_REASON": reason,
        "REF": ref,
        "GITHUB_STEP_SUMMARY": str(tmp / "sum"),
    }
    return run(validate, env)[0] == 0


check(accepted("schedule", ""), "the cron is accepted")
check(accepted("workflow_dispatch", "broken hook release"), "a reasoned hotfix is accepted")
check(not accepted("workflow_dispatch", ""), "an empty reason is refused")
check(not accepted("workflow_dispatch", " "), "a blank reason is refused")
check(not accepted("workflow_dispatch", "x  y   z"), "a token reason is refused")
check(
    not accepted("workflow_dispatch", "broken hook release", "refs/heads/topic"),
    "a hotfix off main is refused",
)
check(not accepted("push", "broken hook release"), "no other event is accepted")

# 6. What branch protection waits on -----------------------------------------
R = "release-please--branches--main"
log = tmp / "gh.log"

soft = [
    s.get("name", "step")
    for s in [
        jobs("weekly-release.yml")["validate"],
        *jobs("weekly-release.yml")["validate"]["steps"],
    ]
    if "continue-on-error" in s
]
check(not soft, "no continue-on-error on the train validate job or its steps")

# The required checks on main, including matrix suffixes. A check behind
# on.paths never reports on an unmatched PR and blocks it for good.
REQUIRED = [
    "Check Version Bump & Changelog", "Build", "Static Analysis", "Dependency Audit", "Secret Scanning",
    "Security Tests", "Unit Tests (node 22)", "TypeScript Tests (node 22, shard 1/4)",
    "TypeScript Tests (node 22, shard 2/4)", "TypeScript Tests (node 22, shard 3/4)",
    "TypeScript Tests (node 22, shard 4/4)", "Validation Summary", "CI Summary", "Agents & Skills",
    "CC Plugin Validate", "Manifests & Schemas", "PR Playground", "Validate Renderer", "Build (CI)",
    "Build (Plugin Validation)", "Mods", "Docs Site Build", "standards gate (base scripts, head as data)",
    "Private names", "CodeQL Analysis (javascript-typescript)",
]  # fmt: skip


def reported_names(job: dict, template: str) -> list[str]:
    # Screen out unrelated jobs before rejecting unsupported matrix forms.
    # This pattern can only select candidates. Actual reporters still need
    # a concrete name from the matrix below.
    if "${{" in template:
        parts = re.split(r"\$\{\{.*?\}\}", template)
        candidate = ".*".join(map(re.escape, parts))
        if not any(re.fullmatch(candidate, name) for name in REQUIRED):
            return []
    elif not any(name == template or name.startswith(f"{template} (") for name in REQUIRED):
        return []

    if re.search(r"\$\{\{\s*matrix\s*\[", template):
        check(False, f"{template}: matrix bracket syntax is unsupported, use matrix.axis")
        return []
    strategy = job.get("strategy", {})
    if not isinstance(strategy, dict):
        check(False, f"{template}: strategy must be a mapping")
        return []
    if "matrix" not in strategy:
        return [template]
    matrix = strategy["matrix"]
    if not isinstance(matrix, dict) or not matrix:
        check(False, f"{template}: matrix must be a nonempty mapping")
        return []
    if "include" in matrix:
        check(False, f"{template}: matrix.include is unsupported")
        return []
    excluded = matrix.get("exclude", [])
    if not isinstance(excluded, list) or not all(isinstance(row, dict) for row in excluded):
        check(False, f"{template}: matrix.exclude must be a list of mappings")
        return []

    axes = {}
    for key, values in matrix.items():
        if key == "exclude":
            continue
        # The Unit Tests axis selects its first JSON list on pull requests.
        if isinstance(values, str):
            pr = re.fullmatch(
                r"\$\{\{ github.event_name == 'pull_request' && fromJSON\('([^']+)'\) "
                r"\|\| fromJSON\('[^']+'\) \}\}",
                values,
            )
            if pr:
                try:
                    values = json.loads(pr[1])
                except ValueError:
                    check(False, f"{template}: invalid JSON for matrix axis {key}")
                    return []
        if not isinstance(values, list):
            check(False, f"{template}: unsupported matrix axis {key}")
            return []
        axes[key] = values

    names = []
    for values in product(*axes.values()):
        row = dict(zip(axes, values, strict=True))
        if any(
            all(k in row and str(row[k]).casefold() == str(v).casefold() for k, v in rule.items())
            for rule in excluded
        ):
            continue
        if "${{" in template:
            name = re.sub(
                r"\$\{\{\s*matrix\.([\w-]+)\s*\}\}",
                lambda m, row=row: str(row.get(m[1], m[0])),
                template,
            )
        else:
            name = f"{template} ({', '.join(map(str, values))})"
        names.append(name)
    return names


reporters: dict[str, list[str]] = {name: [] for name in REQUIRED}
filtered: list[str] = []
for wf in sorted((root / ".github/workflows").glob("*.yml")):
    doc = workflow(wf)
    events = doc.get(True) or {}
    pr_events = (
        {k: v for k, v in events.items() if k in ("pull_request", "pull_request_target")}
        if isinstance(events, dict)
        else {}
    )
    if not pr_events:
        continue
    for key, job in (doc.get("jobs") or {}).items():
        template = str(job.get("name", key))
        for name in reported_names(job, template):
            if name in reporters:
                reporters[name].append(wf.name)
                if any(set(v or {}) & {"paths", "paths-ignore"} for v in pr_events.values()):
                    filtered.append(f"{wf.name}: {name}")
missing = [name for name, found in reporters.items() if not found]
check(not missing, f"every required check has a job that reports it (missing {missing})")
check(not filtered, f"no required check sits behind on.paths (found {filtered})")

# 6b. Release PR lookups -----------------------------------------------------
LOOKUP = "--base main --head release-please--branches--main --limit 500"
found_prs = [
    {
        "number": 9,
        "headRefName": R,
        "isCrossRepository": True,
        "mergeStateStatus": "BEHIND",
        "author": {"login": "app/orchestkit-release-bot"},
    },
    {
        "number": 7,
        "headRefName": R,
        "isCrossRepository": False,
        "mergeStateStatus": "BEHIND",
        "author": {"login": "app/orchestkit-release-bot"},
    },
]
engine_text = (root / ".github/workflows/release-please.yml").read_text()
listings = [
    line
    for line in engine_text.splitlines()
    if "gh pr list --state open" in line and "PR_LIST=" in line
]
check(
    len(listings) == 2 and all(LOOKUP in line for line in listings),
    "both healing lookups ask for the exact branch, limit 500",
)
filters = re.findall(r"jq -c '(\[\.\[\][^']*\]\[0\])'", engine_text)
check(len(filters) == 2, "both healing lookups have a filter")
for i, expr in enumerate(filters):
    picked = subprocess.run(
        ["jq", "-c", expr], input=json.dumps(found_prs), capture_output=True, text=True, check=True
    )
    check(json.loads(picked.stdout)["number"] == 7, f"healing lookup {i + 1} ignores a fork PR")

keep = step(jobs("weekly-release.yml")["open"], "name", "Keep open release PR up to date")
check(
    LOOKUP.split()[-1] == "500" and "--limit 500" in keep["run"],
    "the train lookup has the 500 limit",
)


def updated(prs: list) -> str:
    log.write_text("")
    (tmp / "prs.json").write_text(json.dumps(prs))
    # `gh pr list --jq X` is emulated with the real jq.
    stub = fake_gh(
        f'printf "%s\\n" "$*" >> {log}\n'
        'if [ "$2" = list ]; then\n'
        '  while [ "$#" -gt 0 ]; do [ "$1" = --jq ] && expr="$2"; shift; done\n'
        f'  jq -c "$expr" {tmp}/prs.json\n'
        "fi"
    )
    run(keep["run"], {"GH_TOKEN": "x", "GH_REPO": "o/r"}, stub)
    return " ".join(line for line in log.read_text().splitlines() if "update-branch" in line)


check(updated(found_prs) == "pr update-branch 7", "the train updates only the bot's own branch")
check(updated(found_prs[:1]) == "", "a fork-only match updates nothing")
human = {**found_prs[1], "author": {"login": "someone"}}
check(updated([human]) == "", "a person's PR on the release branch is not updated")

# 6c. The base branch's scope policy decides ---------------------------------


def scope_step(
    job: str, base_has_script: bool, base_readable: bool = True, tip_advanced: bool = False
) -> tuple[int, str]:
    """Run a job's scope step in a scratch clone; report which script ran."""
    work = Path(tempfile.mkdtemp(dir=tmp))
    git = [
        "git",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
    ]

    def sh(*args: str, cwd: Path) -> None:
        subprocess.run([*git, *args], cwd=cwd, check=True, capture_output=True)

    def write(repo: Path, who: str) -> None:
        (repo / "scripts/ci").mkdir(parents=True, exist_ok=True)
        (repo / "scripts/ci/heavy-scope.sh").write_text(f"echo ran={who}\n")

    origin = work / "origin"
    origin.mkdir()
    sh("init", "-q", "-b", "main", cwd=origin)
    if base_has_script:
        write(origin, "base")
    (origin / "f").write_text("x")
    sh("add", "-A", cwd=origin)
    sh("commit", "-qm", "base", cwd=origin)
    base_sha = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=origin, check=True, capture_output=True, text=True
    ).stdout.strip()
    head = work / "head"
    sh("clone", "-q", str(origin), str(head), cwd=work)
    write(head, "head")
    if tip_advanced:
        # The branch moves after the event: its tip now has a script the event's
        # base commit never had.
        write(origin, "tip")
        sh("add", "-A", cwd=origin)
        sh("commit", "-qm", "tip", cwd=origin)
    steps = ci[job]["steps"]
    script = next(s["run"] for s in steps if s.get("id") == "scope")
    out = work / "output"
    env = {
        **BASE_ENV,
        "EVENT_NAME": "pull_request",
        "BASE_REF": "main",
        "BASE_SHA": base_sha if base_readable else "0" * 40,
        "RUNNER_TEMP": str(work),
        "GITHUB_OUTPUT": str(out),
    }
    done = subprocess.run(["bash", "-c", script], cwd=head, env=env, capture_output=True, text=True)
    return done.returncode, out.read_text().strip() if out.exists() else ""


for job in ("heavy-scope",):
    check(scope_step(job, True) == (0, "ran=base"), f"{job}: the base branch's script decides")
    # The PR that introduces the script must not decide its own scope: no head
    # script runs, and every gate is owed.
    check(
        scope_step(job, False) == (0, "deps=true\nhooks=true"),
        f"{job}: a base with no script owes every gate and runs no head script",
    )
    rc, out = scope_step(job, True, base_readable=False)
    check(rc != 0 and out == "", f"{job}: an unreadable base fails closed")
    # The policy comes from the event's base commit, not the branch tip.
    check(
        scope_step(job, False, tip_advanced=True) == (0, "deps=true\nhooks=true"),
        f"{job}: a branch tip that gained the script later does not change the answer",
    )
    check(
        scope_step(job, True, tip_advanced=True) == (0, "ran=base"),
        f"{job}: the event's base commit script wins over a newer tip",
    )

# 6d. The privileged rebuild, executed ----------------------------------------
rebuild = step(engine, "name", "Rebuild hook bundles on the release PR")["run"]
REAL_GIT = shutil.which("git")


def rebuilt(
    author: str = "app/orchestkit-release-bot", diff_fails: bool = False, hooks_behind: bool = False
) -> tuple[int, str, str, str]:
    """Return (rc, commit the build ran on, main's commit, pushed ref)."""
    work = Path(tempfile.mkdtemp(dir=tmp))
    git = [
        REAL_GIT,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
    ]

    def sh(*args: str, cwd: Path) -> str:
        return subprocess.run(
            [*git, *args], cwd=cwd, check=True, capture_output=True, text=True
        ).stdout.strip()

    origin = work / "origin"
    origin.mkdir()
    sh("init", "-q", "-b", "main", cwd=origin)
    for rel_path, body in (
        ("src/hooks/package.json", "{}"),
        ("src/hooks/dist/a.mjs", "old"),
        ("plugins/ork-guards/hooks/dist/a.mjs", "old"),
    ):
        (origin / rel_path).parent.mkdir(parents=True, exist_ok=True)
        (origin / rel_path).write_text(body + "\n")
    sh("add", "-A", cwd=origin)
    sh("commit", "-qm", "base", cwd=origin)
    sh("checkout", "-qb", R, cwd=origin)
    (origin / "CHANGELOG.md").write_text("cut\n")
    sh("add", "-A", cwd=origin)
    sh("commit", "-qm", "release", cwd=origin)
    sh("checkout", "-q", "main", cwd=origin)
    if hooks_behind:
        (origin / "src/hooks/package.json").write_text('{"newer": true}\n')
        sh("commit", "-qam", "hooks moved", cwd=origin)
    clone = work / "clone"
    sh("clone", "-q", str(origin), str(clone), cwd=work)
    sh("config", "user.name", "t", cwd=clone)
    sh("config", "user.email", "t@t", cwd=clone)
    sh("config", "commit.gpgsign", "false", cwd=clone)
    built_on, pushed = work / "built-on", work / "pushed"
    listing = json.dumps(
        [{"headRefName": R, "author": {"login": author}, "number": 7, "isCrossRepository": False}]
    )
    shims = fake_gh(f"printf '%s' '{listing}'")
    (shims / "npm").write_text(
        "#!/usr/bin/env bash\n"
        f'[ "$1" = run ] && {{ {REAL_GIT} rev-parse HEAD > {built_on}; echo new > dist/a.mjs; }}\nexit 0\n'
    )
    diff_arm = '[ "$1" = diff ] && [ "$2" = --name-only ] && exit 128\n' if diff_fails else ""
    (shims / "git").write_text(
        f'#!/usr/bin/env bash\n[ "$1" = push ] && {{ echo "${{@: -1}}" > {pushed}; exit 0; }}\n{diff_arm}exec {REAL_GIT} "$@"\n'
    )
    for name in ("npm", "git"):
        (shims / name).chmod(0o755)
    env = {
        **BASE_ENV,
        "PATH": f"{shims}:{BASE_ENV['PATH']}",
        "GH_TOKEN": "x",
        "GITHUB_REPOSITORY": "o/r",
    }
    done = subprocess.run(
        ["bash", "-e", "-c", rebuild], cwd=clone, env=env, capture_output=True, text=True
    )
    read = lambda p: p.read_text().strip() if p.exists() else ""  # noqa: E731
    return done.returncode, read(built_on), sh("rev-parse", "origin/main", cwd=clone), read(pushed)


rc, ran_on, main_sha, ref = rebuilt()
check(
    rc == 0 and ran_on == main_sha and ref == f"HEAD:{R}",
    "the build runs on main's commit; only its output lands on the branch",
)
rc, ran_on, _, ref = rebuilt(author="dependabot[bot]")
check(ran_on == "" and ref == "", "another bot's release PR is neither built nor pushed to")
rc, ran_on, _, ref = rebuilt(diff_fails=True)
check(rc != 0 and ran_on == "" and ref == "", "an unreadable diff fails the step")
rc, ran_on, _, ref = rebuilt(hooks_behind=True)
check(rc != 0 and ref == "", "a cut behind main on src/hooks is not rebuilt")

# 7. CODEOWNERS --------------------------------------------------------------
rows = [
    line.split()
    for line in (root / ".github/CODEOWNERS").read_text().splitlines()
    if line.strip() and not line.startswith("#")
]
owned = {r[0]: r[1:] for r in rows}
OWNED = (
    "/version.txt",
    "/.release-please-manifest.json",
    "/CHANGELOG.md",
    "/.github/",
    # They decide which gates run, or check that deciding: unowned, one
    # unreviewed PR could switch a gate off.
    "/scripts/ci/heavy-scope.sh",
    "/scripts/ci/rp-diff-gate-decision.sh",
    "/scripts/ci/check-lean-ci-wiring.py",
)
for path in OWNED:
    check(owned.get(path) == ["@yonatangross"], f"code owner of {path} is the operator alone")
check("*" not in owned, "no catch-all owner: ordinary PRs need no code-owner review")

print(f"\nResults: {passes} passed, {fails} failed")
sys.exit(1 if fails else 0)
