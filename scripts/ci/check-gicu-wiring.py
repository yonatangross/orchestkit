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
engine = jobs("release-please.yml")["release-please"]
mode = step(engine, "id", "mode")
check(
    mode["env"].get("TRAIN_REASON") == "${{ inputs.train_reason }}",
    "mode reads the train_reason input",
)
check(
    step(engine, "id", "release")["with"].get("skip-github-pull-request")
    == "${{ steps.mode.outputs.skip_pr }}",
    "the action obeys the mode step",
)
PRS = {
    "no release PR": [],
    "bot release PR": [
        {"headRefName": "release-please--branches--main", "isCrossRepository": False}
    ],
    "fork look-alike": [
        {"headRefName": "release-please--branches--main", "isCrossRepository": True}
    ],
}


def skip_pr(event: str, reason: str, prs: list) -> str:
    out = tmp / "out"
    out.write_text("")
    listing = tmp / "prs.json"
    listing.write_text(json.dumps(prs))
    # A lookup added later would see these PRs: count them the way gh --jq would.
    stub = fake_gh(f"jq length {listing}")
    rc, _ = run(
        mode["run"],
        {"EVENT_NAME": event, "TRAIN_REASON": reason, "GITHUB_OUTPUT": str(out), "GH_TOKEN": "x"},
        stub,
    )
    found = re.search(r"^skip_pr=(\w+)$", out.read_text(), re.M)
    return found.group(1) if rc == 0 and found else "error"


for label, prs in PRS.items():
    check(skip_pr("push", "", prs) == "true", f"push with {label}: no release PR step")
check(
    skip_pr("workflow_dispatch", "", []) == "true", "dispatch without a reason: no release PR step"
)
check(
    skip_pr("workflow_dispatch", "hotfix: x", []) == "false", "dispatch with a reason may open one"
)

keep = step(engine, "name", "Keep open release PR up to date")
check(
    not evaluate(keep["if"], {"github.event_name": "push"}),
    "a push does not update the release branch",
)
check(evaluate(keep["if"], {"github.event_name": "workflow_dispatch"}), "a dispatch does")

# 5. The weekly train --------------------------------------------------------
train = jobs("weekly-release.yml")["release"]["steps"][0]["run"]


def train_call(event: str, reason: str) -> tuple[int, str]:
    log = tmp / "gh.log"
    log.write_text("")
    stub = fake_gh(f'printf "%s\\n" "$*" >> {log}')
    rc, _ = run(
        train,
        {
            "EVENT_NAME": event,
            "HOTFIX_REASON": reason,
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_STEP_SUMMARY": str(tmp / "sum"),
            "GH_TOKEN": "x",
        },
        stub,
    )
    return rc, log.read_text()


rc, call = train_call("schedule", "")
check(rc == 0 and "train_reason=weekly train" in call, "the cron opens the train")
rc, call = train_call("workflow_dispatch", "broken release")
check(
    rc == 0 and "train_reason=hotfix: broken release" in call, "a hotfix dispatch passes its reason"
)
rc, call = train_call("workflow_dispatch", "  ")
check(rc != 0 and not call, "a manual run without a reason opens nothing")

# 6. Operator approval -------------------------------------------------------


def approval(head: str, reviews: list | None, auto_merge: dict | None = None) -> str:
    pr = tmp / "pr.json"
    pr.write_text(json.dumps({"head": {"ref": head, "sha": "abc"}, "auto_merge": auto_merge}))
    rv = tmp / "reviews.json"
    if reviews is None:
        rv = tmp / "absent.json"
    else:
        rv.write_text(json.dumps(reviews))
    done = subprocess.run(
        ["bash", str(root / "scripts/ci/release-approval.sh")],
        env={
            **BASE_ENV,
            "OPERATOR": "op",
            "RELEASE_APPROVAL_PR": str(pr),
            "RELEASE_APPROVAL_REVIEWS": str(rv),
        },
        capture_output=True,
        text=True,
    )
    found = re.search(r"^state=(\w+)$", done.stdout, re.M)
    return found.group(1) if done.returncode == 0 and found else "error"


def review(state: str, who: str = "op", sha: str = "abc") -> dict:
    return {"state": state, "user": {"login": who}, "commit_id": sha}


R = "release-please--branches--main"
check(approval("feat/x", None) == "success", "an ordinary PR passes")
check(approval(R, []) == "failure", "an unreviewed release PR is red")
check(approval(R, [review("APPROVED")]) == "success", "operator approval of this head passes")
check(
    approval(R, [review("APPROVED"), review("COMMENTED")]) == "success", "a later comment keeps it"
)
check(
    approval(R, [review("APPROVED", sha="old")]) == "failure",
    "approval of an older head does not count",
)
check(
    approval(R, [review("APPROVED", who="bot")]) == "failure",
    "someone else's approval does not count",
)
check(
    approval(R, [review("APPROVED"), review("CHANGES_REQUESTED")]) == "failure",
    "a later change request wins",
)
check(approval(R, None) == "error", "unreadable reviews give no verdict")
armed = {"merge_method": "squash"}
check(
    approval(R, [review("APPROVED")], armed) == "failure",
    "armed auto-merge is red even when approved",
)
check(
    approval("feat/x", None, armed) == "success",
    "auto-merge on an ordinary PR is not this gate's business",
)
types = yaml.safe_load((root / ".github/workflows/release-approval.yml").read_text())[True][
    "pull_request_target"
]["types"]
check(
    {"auto_merge_enabled", "auto_merge_disabled"} <= set(types),
    "arming and disarming rerun the gate",
)

gate = jobs("release-approval.yml")["status"]
posted = gate["steps"][-1]
check("context=release-approval" in posted["run"], "the status context is release-approval")
check(posted["env"].get("OPERATOR") == "yonatangross", "the operator login is the code owner")

print(f"\nResults: {passes} passed, {fails} failed")
sys.exit(1 if fails else 0)
