"""scripts/bump-stable-pin.sh pins the stable set, including the first ork-guards listing (#4936).

Runs the real script on fixture copies under TMPDIR and reads the file it
wrote, so the gate checks the rendered marketplace, not two records agreeing.

Cases:
1. Bump to 1.1.0: ork ends at version 1.1.0 and ref v1.1.0; ork-alpha and the
   mod entry are byte-for-byte untouched; exit 0.
2. Rerun at 1.1.0: exit 3, file unchanged.
3. ork missing from the marketplace: exit 1, file unchanged.
4. An entry outside the stable set is pinned: exit 1, file unchanged.
5. Prerelease 1.2.0-alpha.1: exit 3, file unchanged.

Case 1 is the positive control: a harness that refuses everything fails it.
The run counter fails the gate if the script ran fewer times than planned.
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
        entry("ork-guards", "plugins/ork-guards", "v1.0.0", "1.0.0"),
        entry("a-mod", "mods/a-mod", "main", "0.0.1"),
    ],
}

failures: list[str] = []
ran = 0


def run(fixture: dict, version: str, omit: str = "") -> tuple[int, dict, str]:
    global ran
    tmp = Path(tempfile.mkdtemp(prefix="bump-stable-pin-"))
    try:
        mkt = tmp / "marketplace.json"
        mkt.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")
        repo = tmp / "fixture.git"
        subprocess.run(
            ["bash", str(ROOT / "tests/unit/guard-tag-fixture.sh"), str(repo), version, omit], check=True
        )
        proc = subprocess.run(
            ["bash", str(SCRIPT), version, str(mkt)],
            # An inherited Git location would read the real repository.
            env={**{k: v for k, v in os.environ.items() if not k.startswith("GIT_")}, "GIT_DIR": str(repo)},
            capture_output=True,
            text=True,
            timeout=60,
        )
        ran += 1
        if proc.returncode:
            expect(mkt.read_text(encoding="utf-8") == json.dumps(fixture, indent=2) + "\n",
                   "a refused pin modified marketplace bytes")
        out = json.loads(mkt.read_text(encoding="utf-8"))
        return proc.returncode, out, (proc.stdout + proc.stderr).strip()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def by_name(data: dict) -> dict[str, dict]:
    return {p["name"]: p for p in data["plugins"]}


def expect(cond: bool, msg: str) -> None:
    if not cond:
        failures.append(msg)


def case_bump_stable() -> None:
    rc, out, log = run(BASE, "1.1.0")
    expect(rc == 0, f"bump both: exit {rc}, want 0 ({log})")
    got = by_name(out)
    for name in ("ork", "ork-guards"):
        e = got.get(name, {})
        expect(
            e.get("version") == "1.1.0", f"bump both: {name} version {e.get('version')}, want 1.1.0"
        )
        expect(
            e.get("source", {}).get("ref") == "v1.1.0",
            f"bump both: {name} ref {e.get('source', {}).get('ref')}, want v1.1.0",
        )
    base = by_name(BASE)
    for name in ("ork-alpha", "a-mod"):
        expect(got.get(name) == base[name], f"bump both: {name} changed, must stay untouched")


def case_rerun_noop() -> None:
    pinned = copy.deepcopy(BASE)
    for p in pinned["plugins"]:
        if p["name"] in ("ork", "ork-guards"):
            p["version"] = "1.1.0"
            p["source"]["ref"] = "v1.1.0"
    rc, out, log = run(pinned, "1.1.0")
    expect(rc == 3, f"rerun: exit {rc}, want 3 ({log})")
    expect(out == pinned, "rerun: file changed on a no-op")


def case_stable_missing() -> None:
    fixture = copy.deepcopy(BASE)
    fixture["plugins"] = [p for p in fixture["plugins"] if p["name"] != "ork"]
    rc, out, log = run(fixture, "1.1.0")
    expect(rc == 1, f"ork missing: exit {rc}, want 1 ({log})")
    expect(out == fixture, "ork missing: file changed on a refusal")


def case_first_listing() -> None:
    fixture = copy.deepcopy(BASE)
    fixture["plugins"] = [p for p in fixture["plugins"] if p["name"] != "ork-guards"]
    fixture["description"] = "Previous release"
    for missing in (".claude-plugin/plugin.json", "hooks/dist/skill.mjs",
                    "hooks/bin/normalize-input.mjs", "hooks/bin/cc-output-keys.generated.mjs",
                    "hooks/bin/project-dir.mjs", "hooks/bin/bundle-map.mjs",
                    "hooks/bin/output-guard.mjs", "hooks/bin/analytics-rotate.mjs"):
        rc, out, log = run(fixture, "13.0.0", missing)
        expect(rc == 1 and missing in log, f"incomplete tag: {log}")
        expect(out == fixture, "incomplete tag: the stable listing changed")
    for change, reason in (("off-main", "not on origin/main"), ("other-build", "different builds"),
                           ("no-build-id", "different builds"), ("no-export", "does not export scopedReview"),
                           ("fewer-hooks", "hooks.json differs"), ("other-ork", "ork is not version 13.0.0"),
                           ("no-options", "ork-guards has no options"),
                           ("changed-script", "does not match plugins/ork"),
                           ("added-script", "does not match plugins/ork"), ("bad-pins", "NOT JSON")):
        rc, out, log = run(fixture, "13.0.0", change)
        expect(rc == 1 and reason in log, f"{change}: exit {rc}, {log}")
        expect(out == fixture, f"{change}: the stable listing changed")
    rc, out, log = run(fixture, "13.0.0", "bad-handler")
    expect(rc == 1 and "pretool/absent" in log, f"unregistered handler: {log}")
    expect(out == fixture, "bad handler: the stable listing changed")
    rc, out, log = run(fixture, "13.0.0")
    got = by_name(out)
    expect(rc == 0, f"first listing failed: {log}")
    expect("ork-guards" in out["description"] and "No hooks" in got["ork"]["description"], "stale descriptions")
    expect(got.get("ork-guards", {}).get("source") == {
        **got["ork"]["source"], "path": "plugins/ork-guards", "ref": "v13.0.0"
    }, "first listing used wrong path or tag")
    expect(out["plugins"][1] == BASE["plugins"][1], "alpha moved")
    expect(got.get("ork-guards", {}).get("version") == "13.0.0", "first listing version")


def case_retire_lite() -> None:
    """12.6.0 lists ork-lite. The 13.0.0 pin moves its users to ork in the same write."""
    fixture = copy.deepcopy(BASE)
    fixture["renames"] = {"ork-extras": None}
    fixture["plugins"] = [p for p in fixture["plugins"] if p["name"] != "ork-guards"]
    fixture["plugins"].append(entry("ork-lite", "plugins/ork-lite", "v1.0.0", "1.0.0"))
    rc, out, log = run(fixture, "13.0.0", "hooks/dist/skill.mjs")
    expect(rc == 1 and out == fixture, f"incomplete tag: ork-lite must stay listed ({log})")
    rc, out, log = run(fixture, "13.0.0")
    got = by_name(out)
    expect(rc == 0, f"retire ork-lite: exit {rc}, want 0 ({log})")
    expect("ork-lite" not in got and "ork-guards" in got, "retire ork-lite: wrong plugin list")
    expect(out.get("renames") == {"ork-extras": None, "ork-lite": "ork"}, f"retire ork-lite: renames {out.get('renames')}")
    expect(got["ork"]["source"]["ref"] == "v13.0.0", "retire ork-lite: ork not pinned in the same write")
    expect(out["plugins"][1] == BASE["plugins"][1], "retire ork-lite: alpha moved")
    rc, same, log = run(out, "13.0.0")
    expect(rc == 3 and same == out, f"retire ork-lite: a rerun must change nothing ({log})")


def case_other_pinned() -> None:
    fixture = copy.deepcopy(BASE)
    fixture["plugins"].append(entry("another", "plugins/another", "v0.9.0", "0.9.0"))
    rc, out, log = run(fixture, "1.1.0")
    expect(rc == 1, f"other pinned: exit {rc}, want 1 ({log})")
    expect(out == fixture, "other pinned: file changed on a refusal")


def case_prerelease() -> None:
    rc, out, log = run(BASE, "1.2.0-alpha.1")
    expect(rc == 3, f"prerelease: exit {rc}, want 3 ({log})")
    expect(out == BASE, "prerelease: file changed")


def main() -> int:
    if shutil.which("bash") is None or shutil.which("jq") is None:
        print("FAIL test-bump-stable-pin: bash and jq are required")
        return 1
    if not SCRIPT.is_file():
        print(f"FAIL test-bump-stable-pin: missing {SCRIPT}")
        return 1
    os.environ.setdefault("TMPDIR", tempfile.gettempdir())
    case_bump_stable()
    case_rerun_noop()
    case_stable_missing()
    case_first_listing()
    case_retire_lite()
    case_other_pinned()
    case_prerelease()
    expect(ran == 28, f"harness: ran the script {ran} times, want 28")
    if failures:
        print(f"FAIL test-bump-stable-pin: {len(failures)} problem(s)")
        for f in failures:
            print(f"  - {f}")
        return 1
    print(f"PASS test-bump-stable-pin: {ran} runs, stable set pinned")
    return 0


if __name__ == "__main__":
    sys.exit(main())
