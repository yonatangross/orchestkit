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

# 6. release-approval ---------------------------------------------------------
R = "release-please--branches--main"
SHA = "abc"
log = tmp / "gh.log"


def pr(
    number: int,
    head: str,
    armed: bool = False,
    state: str = "open",
    sha: str = SHA,
    base: str = "main",
) -> dict:
    return {
        "number": number,
        "state": state,
        "base": {"ref": base},
        "head": {"ref": head, "sha": sha},
        "auto_merge": {"merge_method": "squash"} if armed else None,
    }


def review(state: str, who: str = "yonatangross", sha: str = SHA) -> dict:
    return {"state": state, "user": {"login": who}, "commit_id": sha}


def judge(
    open_prs: list,
    reviews: list,
    this: dict | None = None,
    pages: tuple[list, list] = ([], []),
    fail_read: str = "",
) -> int:
    """Exit code of the check. A failing read still prints a usable body."""
    d = Path(tempfile.mkdtemp(dir=tmp))
    (d / "list0.json").write_text(json.dumps(open_prs))
    (d / "list1.json").write_text(json.dumps(pages[0]))
    (d / "one.json").write_text(
        json.dumps(
            this
            or (open_prs[0] if open_prs else {"state": "closed", "head": {"sha": ""}, "number": 0})
        )
    )
    (d / "rev0.json").write_text(json.dumps(reviews))
    (d / "rev1.json").write_text(json.dumps(pages[1]))
    broke = {"list": "pulls?state=open", "one": "/pulls/", "reviews": "/reviews"}
    bail = {k: ("exit 1" if fail_read == k else ":") for k in broke}
    stub = fake_gh(
        'case "$*" in\n'
        f"  *--paginate*pulls\\?state=open*) cat {d}/list0.json {d}/list1.json; {bail['list']} ;;\n"
        f"  *pulls\\?state=open*) cat {d}/list0.json; {bail['list']} ;;\n"
        f"  *--paginate*/reviews*) cat {d}/rev0.json {d}/rev1.json; {bail['reviews']} ;;\n"
        f"  */reviews*) cat {d}/rev0.json; {bail['reviews']} ;;\n"
        f"  */pulls/*) cat {d}/one.json; {bail['one']} ;;\n"
        "  *) exit 9 ;;\n"
        "esac"
    )
    number = str((this or (open_prs[0] if open_prs else {"number": 0}))["number"])
    env = {
        "OPERATOR": "yonatangross",
        "HEAD_SHA": SHA,
        "PR_NUMBER": number,
        "GITHUB_REPOSITORY": "o/r",
        "GH_TOKEN": "x",
    }
    return run(f"bash {root}/scripts/ci/release-approval.sh", env, stub)[0]


rel, plain, ok_review = pr(2, R), pr(1, "feat/x"), review("APPROVED")
check(judge([rel], [ok_review]) == 0, "operator approval of this head passes")
check(judge([rel], []) != 0, "no review fails")
check(judge([rel], [review("APPROVED", sha="old")]) != 0, "approval on an old sha fails")
check(judge([rel], [review("DISMISSED")]) != 0, "dismissal: the approval is gone, the check fails")
check(
    judge([rel], [ok_review, review("DISMISSED")]) != 0, "dismissal: a later dismissed review fails"
)
check(judge([rel], [review("DISMISSED"), ok_review]) == 0, "re-approval: passes again")
check(judge([rel], [ok_review, review("CHANGES_REQUESTED")]) != 0, "a later change request fails")
check(
    judge([rel], [review("CHANGES_REQUESTED"), ok_review]) == 0,
    "re-approval after a change request passes",
)
check(judge([rel], [ok_review, review("COMMENTED")]) == 0, "a later comment keeps the approval")
check(
    judge([rel], [review("APPROVED", who="someone")]) != 0, "an approval from another account fails"
)
check(
    judge([rel], [review("APPROVED", who="orchestkit-release-bot[bot]")]) != 0,
    "a bot approval fails",
)
check(judge([pr(2, R, armed=True)], [ok_review]) != 0, "armed auto-merge fails even when approved")
check(judge([pr(3, "release/9.8.x")], []) != 0, "a release/* head needs approval too")
check(judge([pr(1, "feat/x", armed=True)], []) == 0, "an ordinary PR passes")

check(judge([plain, rel], [ok_review], this=plain) != 0, "shared sha: the ordinary PR's run fails")
check(
    judge([plain, rel], [ok_review], this=rel) != 0,
    "shared sha: the release PR's run fails, even approved",
)
check(
    judge([plain, rel], [], this=plain) != 0, "shared sha: ordinary then release, unapproved, fails"
)
check(
    judge([rel, pr(4, "feat/y", base="dev")], [ok_review], this=rel) != 0,
    "shared sha: a PR into another branch counts",
)
check(
    judge([plain, pr(2, R, sha="other")], [], this=plain) == 0,
    "a release PR at another sha is irrelevant",
)
check(
    judge([plain, pr(2, R, state="closed")], [], this=plain) == 0,
    "a closed release PR no longer shares the sha",
)
check(
    judge([plain], [], this=plain, pages=([rel], [])) != 0,
    "a release PR on page two of the open list is found",
)
check(
    judge([rel], [ok_review], pages=([], [review("DISMISSED")])) != 0,
    "a dismissal on page two of reviews counts",
)
check(judge([], [], this=rel) != 0, "a lagging list cannot hide the triggering release PR")
for name, kwargs in (("open list", "list"), ("single PR", "one")):
    check(
        judge([plain], [], this=plain, fail_read=kwargs) != 0, f"a failed live read fails: {name}"
    )
check(judge([rel], [ok_review], fail_read="reviews") != 0, "a failed live read fails: reviews")
check(
    judge(
        [],
        [],
        this={
            "number": 1,
            "state": "closed",
            "base": {"ref": "main"},
            "head": {"ref": "x", "sha": SHA},
        },
    )
    != 0,
    "no open PR at the sha fails",
)

# 6a. The check and what re-runs it -------------------------------------------
doc = yaml.safe_load((root / ".github/workflows/release-approval.yml").read_text())
gate = doc["jobs"]["approval"]
fresh = yaml.safe_load((root / ".github/workflows/release-approval-refresh.yml").read_text())
again = fresh["jobs"]["refresh"]
signal = yaml.safe_load((root / ".github/workflows/release-approval-signal.yml").read_text())

check(gate["name"] == "release-approval", "the required check is this job, named release-approval")
check(
    set(doc[True]) == {"pull_request_target"},
    "the check only ever comes from a PR event, taken from main",
)
types = set(doc[True]["pull_request_target"]["types"])
check(
    {"opened", "synchronize", "reopened", "auto_merge_enabled", "auto_merge_disabled"} <= types,
    "open, new commits, reopen and arming run it",
)
check("closed" not in types, "no run on close, which could only skip")
check(
    doc[True]["pull_request_target"].get("branches") == ["main"], "the check covers PRs into main"
)
check(
    gate["permissions"] == {"contents": "read", "pull-requests": "read"},
    "the check's token cannot write",
)
for path in sorted((root / ".github/workflows").glob("release-approval*.yml")):
    text = path.read_text()
    check(
        "/statuses/" not in text and "statuses:" not in text, f"{path.name} writes no commit status"
    )
check(
    "/statuses/" not in (root / "scripts/ci/release-approval.sh").read_text(),
    "the script writes no commit status",
)
others = [
    f"{wf.name}:{key}"
    for wf in (root / ".github/workflows").glob("*.yml")
    for key, job in (yaml.safe_load(wf.read_text()).get("jobs") or {}).items()
    if "release-approval" in (key, job.get("name")) and wf.name != "release-approval.yml"
]
check(not others, f"no other job reports under the name release-approval (found {others})")
check(
    [s["run"].strip() for s in gate["steps"] if "run" in s]
    == ["bash scripts/ci/release-approval.sh"],
    "the job's conclusion is the script's exit code",
)
for label, job in (
    ("check", gate),
    ("refresh", again),
    ("train validate", jobs("weekly-release.yml")["validate"]),
):
    soft = [s.get("name", "step") for s in [job, *job["steps"]] if "continue-on-error" in s]
    check(not soft, f"no continue-on-error on the {label} job or its steps")
for label, job in (("check", gate), ("refresh", again)):
    check(
        "if" not in job and all("if" not in s for s in job["steps"]), f"the {label} job never skips"
    )
    check("secrets." not in yaml.safe_dump(job), f"the {label} job references no secret")
    check(
        [s["with"] for s in job["steps"] if str(s.get("uses", "")).startswith("actions/checkout@")]
        == [
            {
                "ref": "${{ github.event.repository.default_branch }}",
                "sparse-checkout": "scripts/ci",
                "persist-credentials": False,
            }
        ],
        f"the {label} job checks out the default branch's scripts/ci, never the PR head",
    )
zz = yaml.safe_load((root / ".github/zizmor.yml").read_text())
for name in ("release-approval.yml", "release-approval-refresh.yml"):
    check(
        "zizmor: ignore" not in (root / ".github/workflows" / name).read_text(),
        f"{name}: no inline zizmor ignore",
    )
    check(
        name in zz["rules"]["dangerous-triggers"]["ignore"],
        f"{name}: audited exception in zizmor.yml",
    )

check(
    gate["steps"][-1]["env"].get("OPERATOR") == "yonatangross",
    "the approver is the operator's login",
)
check(judge([rel], [review("APPROVED", who="yonatangross2")]) != 0, "a look-alike login fails")
check(
    set(fresh[True]["workflow_run"]) == {"workflows", "types"},
    "no branch filter on workflow_run: a review run's branch is the PR's",
)
check(
    set(signal[True]["pull_request_review"]["types"]) == {"submitted", "dismissed"},
    "dismissal and re-approval both signal",
)
check(
    signal["permissions"] == {} and all("permissions" not in j for j in signal["jobs"].values()),
    "the signal, which the PR controls, holds no permission",
)
check(set(fresh[True]) == {"workflow_run", "pull_request_target"}, "the refresh is taken from main")
check(
    fresh[True]["workflow_run"]["workflows"] == [signal["name"]],
    "the refresh listens to that signal",
)
check(
    {"opened", "reopened", "synchronize", "closed"}
    <= set(fresh[True]["pull_request_target"]["types"]),
    "a sha gaining or losing a PR refreshes it",
)
check(
    again["permissions"]
    == {"actions": "write", "checks": "read", "contents": "read", "pull-requests": "read"},
    "the refresh can re-run a job and nothing else",
)

env_of = again["steps"][-1]["env"]
check(
    env_of["REFRESH_RELEASE_HEADS"] == "${{ github.event_name == 'workflow_run' }}",
    "a review refreshes every release head",
)
check(
    "github.event.before" in env_of["REFRESH_SHA"] and "synchronize" in env_of["REFRESH_SHA"],
    "a moved PR refreshes the sha it left",
)


def refreshed(
    heads: bool, sha: str = "", minimum: str = "1", jobs_at: int = 1, failures: int = 0
) -> tuple[int, list[str]]:
    d = Path(tempfile.mkdtemp(dir=tmp))
    (d / "prs.json").write_text(json.dumps([pr(2, R, sha="relsha"), pr(1, "feat/x", sha="other")]))
    runs = [{"id": 100 + i, "app": {"slug": "github-actions"}} for i in range(jobs_at)]
    (d / "checks.json").write_text(
        json.dumps({"check_runs": runs + [{"id": 999, "app": {"slug": "intruder"}}]})
    )
    log.write_text("")
    stub = fake_gh(
        f'printf "%s\\n" "$*" >> {log}\n'
        'case "$*" in\n'
        f"  *pulls\\?state=open*) cat {d}/prs.json ;;\n"
        f"  *check-runs*) cat {d}/checks.json ;;\n"
        f'  *rerun*) n=$(cat {d}/n 2>/dev/null || echo 0); echo $((n+1)) > {d}/n; [ "$n" -ge {failures} ] ;;\n'
        "esac"
    )
    env = {
        "GITHUB_REPOSITORY": "o/r",
        "GH_TOKEN": "x",
        "REFRESH_SHA": sha,
        "REFRESH_RELEASE_HEADS": "true" if heads else "false",
        "MIN_CHECKS": minimum,
        "RETRY_SECONDS": "0",
    }
    rc, _ = run(f"bash {root}/scripts/ci/release-approval-refresh.sh", env, stub)
    lines = log.read_text().splitlines()
    seen = [re.search(r"commits/(\w+)/check-runs", x).group(1) for x in lines if "check-runs" in x]
    posts = [re.search(r"jobs/(\d+)/rerun", x).group(1) for x in lines if "rerun" in x]
    return rc, [f"{s}" for s in seen] + posts


check(
    refreshed(True) == (0, ["relsha", "100"]),
    "dismissal and re-approval re-run the release head's check",
)
check(
    refreshed(False, "gone") == (0, ["gone", "100"]), "a closed or moved PR re-runs the sha it left"
)
check(refreshed(False, "new", "2", jobs_at=1) == (0, ["new"]), "a lone new PR is not re-run")
check(
    refreshed(False, "new", "2", jobs_at=2) == (0, ["new", "100", "101"]),
    "shared sha: a second PR re-runs every check there",
)
check(
    refreshed(True, failures=2) == (0, ["relsha", "100", "100", "100"]),
    "a job still running is retried",
)
rc, calls = refreshed(True, failures=99)
check(rc != 0 and calls.count("100") == 8, "a re-run that never succeeds fails the refresh")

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
