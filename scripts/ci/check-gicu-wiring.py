#!/usr/bin/env python3
"""Behaviour of the GICU-lite wiring, not the text of it.

Runs the real step scripts and evaluates the real `if:` expressions parsed from
the workflows, so a comment that keeps the old text, or an extra `&& false`,
cannot pass. Usage: check-gicu-wiring.py <repo root>. Exit 0 clean, 1 otherwise.
"""

import ast
import json
import os
import re
import subprocess
import sys
import tempfile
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


def jobs(name: str) -> dict:
    return yaml.safe_load((root / ".github/workflows" / name).read_text())["jobs"]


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

    def sub(m: re.Match) -> str:
        key = m.group(1)
        return v.get(key, "success" if key.endswith(".result") else "")

    return run(re.sub(r"\$\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}", sub, summary), {})[0]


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

# 3. Warnings ratchet step ---------------------------------------------------
ratchet = step(ci["agent-skill-tests"], "name", "Warnings ratchet (every category)")
for full, runs in (("true", True), ("", True), ("false", False)):
    got_run = evaluate(ratchet["if"], {"steps.scope.outputs.full": full})
    check(got_run == runs, f"ratchet {'runs' if runs else 'skips'} when full='{full}'")

# 4. Who may open a release PR -----------------------------------------------
ACTION = "googleapis/release-please-action@"
openers = []
for wf in sorted((root / ".github/workflows").glob("*.yml")):
    for job_name, job in (yaml.safe_load(wf.read_text()).get("jobs") or {}).items():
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
for name in (
    "Refresh CHANGELOG-derived files on the release PR",
    "Setup Node.js for the bundle rebuild",
    "Rebuild hook bundles on the release PR",
):
    cond = step(engine, "name", name).get("if", "true")
    check(not evaluate(cond, {"github.event_name": "push"}), f"a push does not run: {name}")
    check(evaluate(cond, {"github.event_name": "workflow_dispatch"}), f"a dispatch runs: {name}")

# 5. The weekly train --------------------------------------------------------
train_doc = yaml.safe_load((root / ".github/workflows/weekly-release.yml").read_text())
check(
    set(train_doc[True]) == {"schedule", "workflow_dispatch"}, "the train has exactly two triggers"
)
train = train_doc["jobs"]
check(
    train["open"].get("needs") == "validate" and "if" not in train["open"],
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
    for s in [jobs("weekly-release.yml")["validate"], *jobs("weekly-release.yml")["validate"]["steps"]]
    if "continue-on-error" in s
]
check(not soft, "no continue-on-error on the train validate job or its steps")

# The required checks on main, as read on 2026-12-08. A required check behind
# on.paths never reports on an unmatched PR and blocks it for good.
REQUIRED = [
    "Check Version Bump & Changelog", "Build", "Static Analysis", "Dependency Audit", "Secret Scanning",
    "Security Tests", "Unit Tests (node 22)", "TypeScript Tests (node 22, shard 1/4)",
    "TypeScript Tests (node 22, shard 2/4)", "TypeScript Tests (node 22, shard 3/4)",
    "TypeScript Tests (node 22, shard 4/4)", "Validation Summary", "CI Summary", "Agents & Skills",
    "CC Plugin Validate", "Manifests & Schemas", "PR Playground", "Validate Renderer", "Build (CI)",
    "Build (Plugin Validation)", "Mods", "Docs Site Build", "standards gate (base scripts, head as data)",
]  # fmt: skip
reporters: dict[str, list[str]] = {name: [] for name in REQUIRED}
filtered: list[str] = []
for wf in sorted((root / ".github/workflows").glob("*.yml")):
    doc = yaml.safe_load(wf.read_text())
    events = doc.get(True) or {}
    pr_events = {k: v for k, v in events.items() if k in ("pull_request", "pull_request_target")} if isinstance(events, dict) else {}
    if not pr_events:
        continue
    for key, job in (doc.get("jobs") or {}).items():
        template = str(job.get("name", key))
        pattern = ".+".join(re.escape(part) for part in re.split(r"\$\{\{.*?\}\}", template))
        for name in REQUIRED:
            if re.fullmatch(pattern, name):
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


def scope_step(job: str, base_has_script: bool, base_readable: bool = True) -> tuple[int, str]:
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
    head = work / "head"
    sh("clone", "-q", str(origin), str(head), cwd=work)
    write(head, "head")
    steps = ci[job]["steps"]
    script = next(s["run"] for s in steps if s.get("id") == "scope")
    out = work / "output"
    env = {
        **BASE_ENV,
        "EVENT_NAME": "pull_request",
        "BASE_REF": "main" if base_readable else "gone",
        "RUNNER_TEMP": str(work),
        "GITHUB_OUTPUT": str(out),
    }
    done = subprocess.run(["bash", "-c", script], cwd=head, env=env, capture_output=True, text=True)
    return done.returncode, out.read_text().strip() if out.exists() else ""


for job in ("heavy-scope", "agent-skill-tests"):
    check(scope_step(job, True) == (0, "ran=base"), f"{job}: the base branch's script decides")
    check(
        scope_step(job, False) == (0, "ran=head"),
        f"{job}: the head copy only while the base has none",
    )
    rc, out = scope_step(job, True, base_readable=False)
    check(rc != 0 and out == "", f"{job}: an unreadable base fails closed")

# 7. CODEOWNERS --------------------------------------------------------------
rows = [
    line.split()
    for line in (root / ".github/CODEOWNERS").read_text().splitlines()
    if line.strip() and not line.startswith("#")
]
owned = {r[0]: r[1:] for r in rows}
for path in ("/version.txt", "/.release-please-manifest.json", "/CHANGELOG.md", "/.github/"):
    check(owned.get(path) == ["@yonatangross"], f"code owner of {path} is the operator alone")
check("*" not in owned, "no catch-all owner: ordinary PRs need no code-owner review")

print(f"\nResults: {passes} passed, {fails} failed")
sys.exit(1 if fails else 0)
