"""scripts/bump-stable-pin.sh pins the stable set, including lite only when tagged (#4936).

Runs the real script on fixture copies under TMPDIR and reads the file it
wrote, so the gate checks the rendered marketplace, not two records agreeing.

Cases:
1. Bump to 1.1.0: ork ends at version 1.1.0 and ref v1.1.0; ork-alpha and the
   mod entry are byte-for-byte untouched; exit 0.
2. Rerun at 1.1.0: exit 3, file unchanged.
3. ork missing from the marketplace: exit 1, file unchanged.
4. An entry outside the stable set is pinned: exit 1, file unchanged.
5. Prerelease 1.2.0-alpha.1: exit 3, file unchanged.
6. Add lite, rerun, upgrade and return to a tag before lite. Missing tags
   and invalid lite manifests must leave the marketplace untouched.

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
        entry("a-mod", "mods/a-mod", "main", "0.0.1"),
    ],
}

failures: list[str] = []
ran = 0


def run(fixture: dict, version: str, *, lite: bool = False, tagged: bool = True, broken: bool = False) -> tuple[int, dict, str]:
    global ran
    tmp = Path(tempfile.mkdtemp(prefix="bump-stable-pin-"))
    try:
        def git(*args: str) -> str:
            return subprocess.check_output(["git", *args], cwd=tmp, text=True).strip()

        git("init", "-q")
        path = tmp / "plugins/ork-lite/.claude-plugin/plugin.json"
        path.parent.mkdir(parents=True)
        path.write_text("{" if broken else '{"name":"ork","description":"Lite"}')
        if lite:
            git("add", "plugins")
        if tagged:
            git("update-ref", "refs/tags/v" + version, git("write-tree"))
        # Deliberately leave the checkout opposite to the tagged state.
        if lite:
            path.unlink()
        mkt = tmp / "marketplace.json"
        mkt.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")
        proc = subprocess.run(
            ["bash", str(SCRIPT), version, str(mkt)],
            cwd=tmp.parent,
            capture_output=True,
            text=True,
            timeout=60,
        )
        ran += 1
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
    expect("ork-lite" not in got, "untagged lite must stay out of the marketplace")
    for name in ("ork",):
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
        if p["name"] == "ork":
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


def case_lite_release() -> None:
    rc, out, log = run(BASE, "1.1.0", lite=True)
    expect(rc == 0, f"first lite release: {log}")
    got = by_name(out)
    expected = dict(got["ork"]["source"], path="plugins/ork-lite")
    expect(got["ork-lite"]["source"] == expected, "lite must use the same tag and its own path")
    expect(got["ork-lite"]["version"] == "1.1.0", "lite version missing")
    expect(out["plugins"][1] == BASE["plugins"][1], "alpha moved")
    rc, same, _ = run(out, "1.1.0", lite=True)
    expect(rc == 3 and same == out, "lite rerun changed marketplace")
    rc, later, _ = run(out, "1.2.0", lite=True)
    expect(rc == 0 and by_name(later)["ork-lite"]["source"]["ref"] == "v1.2.0", "lite upgrade")
    rc, unchanged, log = run(later, "1.3.0", tagged=False)
    expect(rc == 1 and unchanged == later and "cannot read" in log, "missing tag changed pins")
    rc, unchanged, log = run(later, "1.3.0", lite=True, broken=True)
    expect(rc == 1 and unchanged == later and "invalid ork-lite" in log, "broken lite published")
    rc, old, _ = run(later, "1.0.0")
    expect(rc == 0 and old == BASE, "older tag must remove unavailable lite and pin ork")


def main() -> int:
    if shutil.which("bash") is None or shutil.which("jq") is None:
        print("FAIL test-bump-stable-pin: bash and jq are required")
        return 1
    if not SCRIPT.is_file():
        print(f"FAIL test-bump-stable-pin: missing {SCRIPT}")
        return 1
    os.environ.setdefault("TMPDIR", tempfile.gettempdir())
    case_bump_stable()
    case_lite_release()
    case_rerun_noop()
    case_stable_missing()
    case_other_pinned()
    case_prerelease()
    expect(ran == 11, f"harness: ran the script {ran} times, want 11")
    if failures:
        print(f"FAIL test-bump-stable-pin: {len(failures)} problem(s)")
        for f in failures:
            print(f"  - {f}")
        return 1
    print(f"PASS test-bump-stable-pin: {ran} runs, stable set pinned")
    return 0


if __name__ == "__main__":
    sys.exit(main())
