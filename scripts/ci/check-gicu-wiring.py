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
                if str(s.get("with", {}).get("skip-github-pull-request", "false")).lower() != "true":
                    openers.append(f"{wf.name}:{job_name}")
check(openers == ["weekly-release.yml:open"], f"only the train can open a release PR (found {openers})")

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
check(set(train_doc[True]) == {"schedule", "workflow_dispatch"}, "the train has exactly two triggers")
train = train_doc["jobs"]
check(train["open"].get("needs") == "validate" and "if" not in train["open"], "a rejected trigger skips `open`")
check("secrets." not in yaml.safe_dump(train["validate"]), "validation holds no secret")
validate = train["validate"]["steps"][0]["run"]


def accepted(event: str, reason: str, ref: str = "refs/heads/main") -> bool:
    env = {"EVENT_NAME": event, "HOTFIX_REASON": reason, "REF": ref, "GITHUB_STEP_SUMMARY": str(tmp / "sum")}
    return run(validate, env)[0] == 0


check(accepted("schedule", ""), "the cron is accepted")
check(accepted("workflow_dispatch", "broken hook release"), "a reasoned hotfix is accepted")
check(not accepted("workflow_dispatch", ""), "an empty reason is refused")
check(not accepted("workflow_dispatch", " "), "a blank reason is refused")
check(not accepted("workflow_dispatch", "x  y   z"), "a token reason is refused")
check(not accepted("workflow_dispatch", "broken hook release", "refs/heads/topic"), "a hotfix off main is refused")
check(not accepted("push", "broken hook release"), "no other event is accepted")

# 6. release-guard (defense in depth) ----------------------------------------


def pr(number: int, head: str, armed: bool, state: str = "open") -> dict:
    return {
        "number": number,
        "state": state,
        "base": {"ref": "main"},
        "head": {"ref": head},
        "auto_merge": {"merge_method": "squash"} if armed else None,
    }


def guard(this: dict | None, at_sha: list | None) -> int:
    one, many = tmp / "one.json", tmp / "many.json"
    for path, data in ((one, this), (many, at_sha)):
        path.unlink(missing_ok=True)
        if data is not None:
            path.write_text(json.dumps(data))
    return subprocess.run(
        ["bash", str(root / "scripts/ci/release-guard.sh")],
        env={**BASE_ENV, "RELEASE_GUARD_PR": str(one), "RELEASE_GUARD_SHA_PRS": str(many)},
        capture_output=True,
        text=True,
    ).returncode


R = "release-please--branches--main"
plain = pr(1, "feat/x", True)
check(guard(plain, [plain]) == 0, "auto-merge on an ordinary PR passes")
check(guard(pr(2, R, False), []) == 0, "an unarmed release PR passes")
check(guard(pr(2, R, True), []) == 1, "an armed release PR is red")
check(guard(plain, [plain, pr(2, R, True)]) == 1, "another PR at the same sha cannot turn it green")
check(guard(pr(2, R, True, "closed"), []) == 0, "a closed PR is not judged")
check(guard(None, []) != 0, "an unreadable PR is red")

doc = yaml.safe_load((root / ".github/workflows/release-guard.yml").read_text())
check(set(doc[True]) == {"pull_request_target"}, "the guard's definition only comes from main")
types = set(doc[True]["pull_request_target"]["types"])
check({"auto_merge_enabled", "auto_merge_disabled", "synchronize"} <= types, "arming and disarming rerun the guard")
gate = doc["jobs"]["guard"]
check(gate["name"] == "release-guard" and "if" not in gate, "the required check is release-guard and never skips")
check(set(gate["permissions"].values()) == {"read"}, "the guard token cannot write")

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
