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


def pr(number: int, head: str, armed: bool = False, state: str = "open", sha: str = SHA) -> dict:
    return {
        "number": number,
        "state": state,
        "base": {"ref": "main"},
        "head": {"ref": head, "sha": sha},
        "auto_merge": {"merge_method": "squash"} if armed else None,
    }


def review(state: str, who: str = "yonatangross", sha: str = SHA) -> dict:
    return {"state": state, "user": {"login": who}, "commit_id": sha}


def api(pr_pages: list, review_pages: list | None) -> Path:
    """A gh stub. Without --paginate it serves page one only, like the real one."""
    d = Path(tempfile.mkdtemp(dir=tmp))
    for kind, pages in (("prs", pr_pages), ("reviews", review_pages or [])):
        for i, page in enumerate(pages):
            (d / f"{kind}{i}.json").write_text(json.dumps(page))
    fail_reviews = "exit 1" if review_pages is None else ":"
    return fake_gh(
        f'printf "%s\\n" "$*" >> {log}\n'
        'case "$*" in\n'
        "  *-X\\ POST*) : ;;\n"
        f"  *--paginate*commits/*/pulls*) cat {d}/prs*.json ;;\n"
        f"  *commits/*/pulls*) cat {d}/prs0.json ;;\n"
        f"  *--paginate*/reviews*) {fail_reviews}; cat {d}/reviews*.json ;;\n"
        f"  */reviews*) {fail_reviews}; cat {d}/reviews0.json ;;\n"
        "  *) echo '[]' ;;\n"
        "esac"
    )


def verdict(prs: list, reviews: list | None, more_prs: list = [], more_reviews: list = []) -> str:  # noqa: B006
    pr_pages = [prs] + ([more_prs] if more_prs else [])
    review_pages = None if reviews is None else [reviews] + ([more_reviews] if more_reviews else [])
    log.write_text("")
    rc, out = run(
        f"bash {root}/scripts/ci/release-approval.sh",
        {"OPERATOR": "yonatangross", "HEAD_SHA": SHA, "GITHUB_REPOSITORY": "o/r", "GH_TOKEN": "x"},
        api(pr_pages, review_pages),
    )
    found = re.search(r"^state=(\w+)$", out, re.M)
    return found.group(1) if rc == 0 and found else "no verdict"


rel = [pr(2, R)]
ok_review = review("APPROVED")
check(verdict(rel, [ok_review]) == "success", "operator approval of this head is green")
check(verdict(rel, []) == "failure", "no review is red")
check(verdict(rel, [review("APPROVED", sha="old")]) == "failure", "approval on an old sha is red")
check(verdict(rel, [review("DISMISSED")]) == "failure", "a dismissed review is red")
check(
    verdict(rel, [ok_review, review("DISMISSED")]) == "failure", "a later dismissed review is red"
)
check(
    verdict(rel, [review("APPROVED", who="someone")]) == "failure",
    "an approval from another account is red",
)
check(
    verdict(rel, [review("APPROVED", who="orchestkit-release-bot[bot]")]) == "failure",
    "a bot approval is red",
)
check(
    verdict(rel, [ok_review, review("CHANGES_REQUESTED")]) == "failure",
    "a later change request is red",
)
check(
    verdict(rel, [ok_review, review("COMMENTED")]) == "success",
    "a later comment keeps the approval",
)
check(
    verdict([pr(2, R, armed=True)], [ok_review]) == "failure",
    "armed auto-merge is red even when approved",
)
check(verdict([pr(3, "release/9.8.x")], []) == "failure", "a release/* head needs approval too")
check(verdict([pr(1, "feat/x", armed=True)], []) == "success", "an ordinary PR is green")
check(
    verdict([pr(1, "feat/x"), pr(2, R)], []) == "failure",
    "an ordinary PR at the same sha cannot turn it green",
)
check(
    verdict([pr(1, "feat/x"), pr(2, R, sha="other")], []) == "success",
    "a PR that only contains the commit is not judged",
)
check(
    verdict([pr(1, "feat/x")], [], more_prs=[pr(2, R)]) == "failure",
    "a release PR on page two of PRs is found",
)
check(
    verdict(rel, [ok_review], more_reviews=[review("DISMISSED")]) == "failure",
    "a dismissal on page two of reviews counts",
)
check(verdict(rel, None) == "no verdict", "unreadable reviews give no verdict")
check(verdict([], []) == "no verdict", "no PR at the sha gives no verdict")


def with_failing_read(pattern: str) -> tuple[int, str]:
    """The event path (PR_NUMBER set) with one live read failing."""
    one = tmp / "single.json"
    one.write_text(json.dumps(pr(1, "feat/x")))
    stub = fake_gh(
        'case "$*" in\n'
        f"  *{pattern}*) cat {one}; exit 1 ;;\n"
        f"  *commits/*/pulls*|*/pulls/1) cat {one} ;;\n"
        "  *) echo '[]' ;;\n"
        "esac"
    )
    env = {
        "OPERATOR": "yonatangross",
        "HEAD_SHA": SHA,
        "PR_NUMBER": "1",
        "GITHUB_REPOSITORY": "o/r",
        "GH_TOKEN": "x",
    }
    return run(f"bash {root}/scripts/ci/release-approval.sh", env, stub)


# The failing read still prints a usable body, so swallowing the exit code
# (`|| true`) would turn it green.
for label, pattern in (("the PRs-at-sha read", "commits/"), ("the single PR read", "/pulls/1")):
    rc, out = with_failing_read(pattern)
    check(rc != 0 and "state=" not in out, f"a failed live read gives no verdict: {label}")

# 6a. The publisher, executed -------------------------------------------------
doc = yaml.safe_load((root / ".github/workflows/release-approval.yml").read_text())
check(
    set(doc[True]) == {"pull_request_target", "workflow_run"},
    "the publisher is only ever taken from main",
)
types = set(doc[True]["pull_request_target"]["types"])
check(
    {"opened", "synchronize", "reopened", "auto_merge_enabled", "auto_merge_disabled"} <= types,
    "open, new commits, reopen and arming re-evaluate",
)
signal = yaml.safe_load((root / ".github/workflows/release-approval-signal.yml").read_text())
check(
    set(signal[True]["pull_request_review"]["types"]) == {"submitted", "dismissed"},
    "a review or a dismissal signals",
)
check(
    doc[True]["workflow_run"]["workflows"] == [signal["name"]],
    "the publisher listens to that signal",
)
check(
    signal["permissions"] == {} and all("permissions" not in j for j in signal["jobs"].values()),
    "the signal, which the PR controls, holds no permission",
)
gate = doc["jobs"]["status"]
check("if" not in gate and all("if" not in s for s in gate["steps"]), "the publisher never skips")
check(
    [s["with"] for s in gate["steps"] if str(s.get("uses", "")).startswith("actions/checkout@")]
    == [
        {
            "ref": "${{ github.event.repository.default_branch }}",
            "sparse-checkout": "scripts/ci",
            "persist-credentials": False,
        }
    ],
    "the one checkout is the default branch's scripts/ci, never the PR head",
)
check(
    gate["permissions"] == {"contents": "read", "pull-requests": "read", "statuses": "write"},
    "the publisher can write statuses and nothing else",
)
check(
    gate["env"]["HEAD_SHA"]
    == "${{ github.event.pull_request.head.sha || github.event.workflow_run.head_sha }}",
    "the status goes on the PR head, for both events",
)
check(
    "zizmor: ignore" not in (root / ".github/workflows/release-approval.yml").read_text(),
    "no inline zizmor ignore",
)
zz = yaml.safe_load((root / ".github/zizmor.yml").read_text())
check(
    "release-approval.yml" in zz["rules"]["dangerous-triggers"]["ignore"],
    "the audited exception is in zizmor.yml",
)

check(gate["steps"][0].get("run") is not None, "the first step is a script")


def published(reviews: list | None) -> list[str]:
    """Run the job's run steps in order, stopping at the first failure."""
    log.write_text("")
    stub = api([rel], None if reviews is None else [reviews])
    work = Path(tempfile.mkdtemp(dir=tmp))
    (work / "scripts").symlink_to(root / "scripts")
    env = {
        **BASE_ENV,
        "PATH": f"{stub}:{BASE_ENV['PATH']}",
        "GH_TOKEN": "x",
        "GITHUB_REPOSITORY": "o/r",
        "HEAD_SHA": SHA,
        "OPERATOR": "yonatangross",
    }
    for s in gate["steps"]:
        if (
            "run" in s
            and subprocess.run(
                ["bash", "-e", "-c", s["run"]], cwd=work, env=env, capture_output=True
            ).returncode
        ):
            break
    posts = [line for line in log.read_text().splitlines() if "-X POST" in line]
    return [
        m.group(1)
        for line in posts
        if f"statuses/{SHA} " in line and "context=release-approval" in line
        for m in [re.search(r"state=(\w+)", line)]
        if m
    ]


check(published([ok_review]) == ["pending", "success"], "approved head: pending, then success")
check(published([]) == ["pending", "failure"], "unapproved head: pending, then failure")
check(published(None) == ["pending"], "a broken run leaves pending, never an old success")

# A failure must stay a failure: no continue-on-error anywhere on the publisher
# or on the train's validation.
for label, job in (("publisher", gate), ("train validate", jobs("weekly-release.yml")["validate"])):
    soft = [s.get("name", "step") for s in [job, *job["steps"]] if "continue-on-error" in s]
    check(not soft, f"no continue-on-error on the {label} job or its steps")
check("secrets." not in yaml.safe_dump(gate), "the publisher references no secret")
check(
    doc[True]["pull_request_target"].get("branches") == ["main"],
    "the publisher covers PRs into main",
)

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
