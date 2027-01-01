"""scripts/bump-stable-pin.sh pins the stable channel to a release tag (#4936).

Runs the real script on fixture copies under TMPDIR and reads the file it
wrote, so the gate checks the rendered marketplace, not two records agreeing.
Every refusal and every no-op must leave the file byte for byte as it was.

Tags below 13.0.0 keep the 12.x rules: ork and ork-lite (when the tag carries it)
are pinned together, also from a hotfix branch that is not on main.
From 13.0.0 the stable set is ork alone. The first such pin takes ork-lite off the
list, renames it to ork, and gives ork a description without hooks, in one write.
It refuses a tag that is missing, off main, of another version, or still has hooks.

The passing cases are the positive control: a harness that refuses everything
fails them. The run counter fails the gate if the script ran fewer times than planned.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "bump-stable-pin.sh"
FIXTURE = ROOT / "tests" / "unit" / "release-tag-fixture.sh"


def entry(name: str, path: str, ref: str, version: str) -> dict:
    return {
        "name": name,
        "version": version,
        "description": f"{name} fixture",
        "source": {
            "source": "git-subdir",
            "url": "https://example.invalid/orchestkit.git",
            "path": path,
            "ref": ref,
        },
    }


BASE = {
    "name": "orchestkit",
    "version": "1.0.0",
    "plugins": [
        entry("ork", "plugins/ork", "v1.0.0", "1.0.0"),
        entry("ork-alpha", "plugins/ork", "main", "1.0.0"),
        entry("a-mod", "mods/a-mod", "main", "0.0.1"),
    ],
}

# The marketplace as 12.6.0 left it: ork and ork-lite pinned to one tag.
V12 = {
    "name": "orchestkit",
    "version": "12.6.0",
    "description": "Marketplace text",
    "renames": {"ork-extras": None},
    "plugins": [
        entry("ork", "plugins/ork", "v12.6.0", "12.6.0"),
        entry("ork-alpha", "plugins/ork", "main", "12.6.0"),
        entry("a-mod", "mods/a-mod", "main", "0.0.1"),
        entry("ork-lite", "plugins/ork-lite", "v12.6.0", "12.6.0"),
    ],
}

failures: list[str] = []
ran = 0


def run(fixture: dict, version: str, *states: str) -> tuple[int, dict, str]:
    global ran
    tmp = Path(tempfile.mkdtemp(prefix="bump-stable-pin-"))
    # An inherited Git location would read the real repository.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    try:
        mkt = tmp / "marketplace.json"
        before = json.dumps(fixture, indent=2) + "\n"
        mkt.write_text(before, encoding="utf-8")
        subprocess.run(["bash", str(FIXTURE), str(tmp), version, *states], check=True, env=env)
        proc = subprocess.run(
            ["bash", str(SCRIPT), version, str(mkt)],
            cwd=tmp.parent,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        ran += 1
        after = mkt.read_text(encoding="utf-8")
        log = (proc.stdout + proc.stderr).strip()
        if proc.returncode:
            expect(after == before, f"exit {proc.returncode} modified marketplace bytes ({log})")
        expect(not (tmp / "marketplace.json.tmp").exists(), f"temporary file left behind ({log})")
        return proc.returncode, json.loads(after), log
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def by_name(data: dict) -> dict[str, dict]:
    return {p["name"]: p for p in data["plugins"]}


def expect(cond: bool, msg: str) -> None:
    if not cond:
        failures.append(msg)


def refused(label: str, fixture: dict, version: str, reason: str, *states: str) -> None:
    rc, _, log = run(fixture, version, *states)
    expect(rc == 1 and reason in log, f"{label}: exit {rc}, want 1 with {reason!r} ({log})")


def pinned_at(data: dict, name: str, version: str) -> bool:
    e = by_name(data).get(name, {})
    return e.get("version") == version and e.get("source", {}).get("ref") == f"v{version}"


def case_bump_stable() -> None:
    rc, out, log = run(BASE, "1.1.0")
    expect(rc == 0, f"bump: exit {rc}, want 0 ({log})")
    expect(pinned_at(out, "ork", "1.1.0"), "bump: ork is not at 1.1.0 @ v1.1.0")
    expect("ork-lite" not in by_name(out), "bump: a tag without ork-lite must not list it")
    expect(out["plugins"][1:] == BASE["plugins"][1:], "bump: alpha or the mod changed")
    rc, same, log = run(out, "1.1.0")
    expect(rc == 3 and same == out, f"rerun: exit {rc}, want 3 ({log})")


def case_v12_hotfix() -> None:
    """A 12.x pin works as before 13: ork-lite stays listed, the tag may be off main."""
    for states in (("lite",), ("lite", "hooks", "off-main")):
        rc, out, log = run(V12, "12.6.1", *states)
        expect(rc == 0, f"12.x pin {states}: exit {rc}, want 0 ({log})")
        expect(pinned_at(out, "ork", "12.6.1") and pinned_at(out, "ork-lite", "12.6.1"),
               f"12.x pin {states}: both entries must be at 12.6.1")
        got = by_name(out)
        expect(got["ork-lite"]["source"] == {**got["ork"]["source"], "path": "plugins/ork-lite"},
               "12.x pin: ork-lite must use the same tag and its own path")
        expect(got["ork"]["description"] == "ork fixture", "12.x pin: ork description changed")
        expect(out["renames"] == V12["renames"], f"12.x pin: renames {out['renames']}")
        expect(out["plugins"][1] == V12["plugins"][1], "12.x pin: alpha moved")
    refused("12.x missing tag", V12, "12.6.1", "cannot read", "lite", "no-tag")
    refused("12.x broken lite", V12, "12.6.1", "invalid ork-lite", "bad-lite")
    rc, out, log = run(V12, "12.4.0")
    expect(rc == 0 and pinned_at(out, "ork", "12.4.0") and "ork-lite" not in by_name(out),
           f"a tag from before ork-lite pins ork only ({log})")


def case_v13() -> None:
    for state, reason in (("no-tag", "cannot read"), ("off-main", "not on origin/main"),
                          ("other-version", "is not version 13.0.0"), ("no-ork", "is not version 13.0.0"),
                          ("hooks", "still contains a hooks folder")):
        refused(f"13.0.0 {state}", V12, "13.0.0", reason, state)
    rc, out, log = run(V12, "13.0.0")
    got = by_name(out)
    expect(rc == 0, f"13.0.0: exit {rc}, want 0 ({log})")
    expect([p["name"] for p in out["plugins"]] == ["ork", "ork-alpha", "a-mod"], f"13.0.0: list {list(got)}")
    expect(pinned_at(out, "ork", "13.0.0"), "13.0.0: ork not pinned in the same write")
    expect("No hooks" in got["ork"]["description"], "13.0.0: ork description still speaks of hooks")
    expect(out["renames"] == {"ork-extras": None, "ork-lite": "ork"}, f"13.0.0: renames {out['renames']}")
    expect(out["description"] == V12["description"], "13.0.0: marketplace description changed")
    refused("12.x after 13.0.0", out, "12.6.1", "refusing to go back", "lite")
    expect(out["plugins"][1:] == V12["plugins"][1:3], "13.0.0: alpha or the mod changed")
    rc, same, log = run(out, "13.0.0")
    expect(rc == 3 and same == out, f"13.0.0 rerun must change nothing ({log})")
    refused("13.0.1 with hooks", out, "13.0.1", "still contains a hooks folder", "hooks")

    # A later pin moves the version only: an edited description survives.
    out["plugins"][0]["description"] = "Edited later"
    rc, later, log = run(out, "13.1.0")
    want = copy.deepcopy(out)
    want["plugins"][0]["version"] = "13.1.0"
    want["plugins"][0]["source"]["ref"] = "v13.1.0"
    expect(rc == 0 and later == want, f"13.1.0 must change only the ork version and ref ({log})")

    # A list without ork-lite needs no rename.
    fixture = copy.deepcopy(V12)
    fixture["plugins"] = fixture["plugins"][:3]
    rc, out, log = run(fixture, "13.0.0")
    expect(rc == 0 and out["renames"] == V12["renames"], f"13.0.0 without ork-lite: {log}")


def case_marketplace_refusals() -> None:
    for version in ("1.1.0", "13.0.0"):
        fixture = copy.deepcopy(BASE)
        fixture["plugins"] = [p for p in fixture["plugins"] if p["name"] != "ork"]
        refused(f"ork missing at {version}", fixture, version, "missing or duplicated")
        fixture = copy.deepcopy(BASE)
        fixture["plugins"].append(entry("another", "plugins/another", "v0.9.0", "0.9.0"))
        refused(f"other pinned at {version}", fixture, version, "outside the stable set")
    fixture = copy.deepcopy(V12)
    fixture["plugins"][3]["source"]["ref"] = "v12.5.0"
    refused("pins disagree", fixture, "12.6.1", "stable pins disagree", "lite")


def case_prerelease() -> None:
    for version in ("1.2.0-alpha.1", "13.0.0-beta.1"):
        rc, _, log = run(V12, version)
        expect(rc == 3, f"prerelease {version}: exit {rc}, want 3 ({log})")


def main() -> int:
    if shutil.which("bash") is None or shutil.which("jq") is None:
        print("FAIL test-bump-stable-pin: bash and jq are required")
        return 1
    for path in (SCRIPT, FIXTURE):
        if not path.is_file():
            print(f"FAIL test-bump-stable-pin: missing {path}")
            return 1
    os.environ.setdefault("TMPDIR", tempfile.gettempdir())
    case_bump_stable()
    case_v12_hotfix()
    case_v13()
    case_marketplace_refusals()
    case_prerelease()
    expect(ran == 25, f"harness: ran the script {ran} times, want 25")
    if failures:
        print(f"FAIL test-bump-stable-pin: {len(failures)} problem(s)")
        for f in failures:
            print(f"  - {f}")
        return 1
    print(f"PASS test-bump-stable-pin: {ran} runs, stable set pinned")
    return 0


if __name__ == "__main__":
    sys.exit(main())
