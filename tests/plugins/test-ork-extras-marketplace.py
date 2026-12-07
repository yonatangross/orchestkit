#!/usr/bin/env python3
"""ork-extras marketplace pin and release-please stamp checks.

Kept from test-ork-extras-split when the lean cut deleted that test's skill lists.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXTRAS_PLUGIN = ROOT / "plugins" / "ork-extras"
MARKETPLACE = ROOT / ".claude-plugin" / "marketplace.json"
RELEASE_PLEASE = ROOT / ".release-please-config.json"
failures: list[str] = []


def stable_pin_problems(plugins: list[dict[str, object]]) -> list[str]:
    """Problems with ork-extras as a member of the pinned stable set.

    ork-extras tracked main (#5220) only until a tag contained it; v10.13.0 is
    the first. Since then it is pinned to the same tag as ork, both moved by
    scripts/bump-stable-pin.sh, and its version must be the version of that tag.
    """

    def ref_of(name: str) -> object:
        for p in plugins:
            if p.get("name") == name:
                src = p.get("source")
                return src.get("ref") if isinstance(src, dict) else None
        return None

    extras = [p for p in plugins if p.get("name") == "ork-extras"]
    if len(extras) != 1:
        return [f"expected one ork-extras entry, found {len(extras)}"]
    eref, oref = ref_of("ork-extras"), ref_of("ork")
    if not isinstance(eref, str) or eref in ("", "main", "HEAD"):
        return [f"ork-extras ref is {eref!r}, not a pin; it belongs to the stable set with ork"]
    if eref != oref:
        return [
            f"ork-extras is pinned to {eref!r} but ork to {oref!r}; the stable set moves together"
        ]
    if eref != f"v{extras[0].get('version')}":
        return [f"ork-extras version {extras[0].get('version')!r} does not match its pin {eref!r}"]
    return []


def check_marketplace() -> None:
    data = json.loads(MARKETPLACE.read_text(encoding="utf-8"))
    plugins = data.get("plugins", [])
    entries = [p for p in plugins if p.get("name") == "ork-extras"]
    if len(entries) != 1:
        failures.append(f"marketplace: expected one ork-extras entry, found {len(entries)}")
        return
    source = entries[0].get("source")
    path = source.get("path") if isinstance(source, dict) else source
    if not isinstance(path, str) or path.strip("./") != "plugins/ork-extras":
        failures.append(f"marketplace: ork-extras source path is {path!r}, want plugins/ork-extras")
    failures.extend(f"marketplace: {p}" for p in stable_pin_problems(plugins))
    # Control: the #5220 state, ork-extras tracking main, must be refused.
    floating = [
        {**p, "source": {"path": "plugins/ork-extras", "ref": "main"}}
        if p.get("name") == "ork-extras"
        else p
        for p in plugins
    ]
    if not stable_pin_problems(floating):
        failures.append("marketplace: control failed, a main-tracking ork-extras was not refused")


def stamp_problems(entries: list[object], plugins: list[dict[str, object]]) -> list[str]:
    """Problems with the by-index marketplace version stamps in release-please extra-files.

    The allowed set is every marketplace entry whose source tracks main under
    plugins/, found by name (the class rule tests/schemas/test-alpha-channel.sh
    uses). An empty allowed set is a problem, so the check cannot pass on nothing.
    """
    names: list[object] = [p.get("name") for p in plugins]
    allowed: set[object] = set()
    for p in plugins:
        src = p.get("source")
        if (
            isinstance(src, dict)
            and src.get("ref") == "main"
            and str(src.get("path", "")).startswith("plugins/")
        ):
            allowed.add(p.get("name"))
    problems: list[str] = []
    if not allowed:
        problems.append(
            "no marketplace entry tracks main, so the allowed by-index stamp set is empty"
        )
    for e in entries:
        if not isinstance(e, dict):
            continue
        m = re.fullmatch(r"\$\.plugins\[(\d+)\]\.version", str(e.get("jsonpath", "")))
        if e.get("path") == ".claude-plugin/marketplace.json" and m:
            idx = int(m.group(1))
            name = names[idx] if idx < len(names) else None
            if name not in allowed:
                problems.append(
                    f"writes marketplace plugins[{idx}] ({name}); only entries that track main "
                    f"may be bumped by index (allowed: {sorted(str(a) for a in allowed)})"
                )
    return problems


def check_release_please() -> None:
    """Every ork-extras version file is bumped by release-please, so versions cannot drift."""
    cfg = json.loads(RELEASE_PLEASE.read_text(encoding="utf-8"))
    entries = [e for pkg in cfg.get("packages", {}).values() for e in pkg.get("extra-files", [])]
    listed = {
        e.get("path")
        for e in entries
        if isinstance(e, dict) and e.get("type") == "json" and e.get("jsonpath") == "$.version"
    }
    want = {"manifests/ork-extras.json"}
    plugin_jsons = sorted(
        str(p.relative_to(ROOT))
        for p in EXTRAS_PLUGIN.rglob("plugin.json")
        if "node_modules" not in p.parts
    )
    if EXTRAS_PLUGIN.is_dir() and not plugin_jsons:
        failures.append("release-please: found zero plugin.json files under plugins/ork-extras")
    want.update(plugin_jsons)
    missing = sorted(want - listed)
    if missing:
        failures.append(f"release-please: extra-files lacks $.version for {missing}")
    # Control: a core file known to be listed must be seen by the same parser.
    if "manifests/ork.json" not in listed:
        failures.append(
            "release-please: control failed, manifests/ork.json not seen in extra-files"
        )
    # release-please may stamp a marketplace entry by index only while that
    # entry tracks main (ork-alpha today): its plugin.json moves on main at
    # release, so the entry must move with it. A pinned entry (ork and
    # ork-extras, the stable set) is owned by bump-stable-pin, so release-please
    # must not write it. #5240 went red on a stamp left on ork-extras.
    mkt = json.loads(MARKETPLACE.read_text(encoding="utf-8"))
    plugins = mkt.get("plugins", [])
    failures.extend(f"release-please: {p}" for p in stamp_problems(entries, plugins))
    # Control: the same rule must refuse a stamp on a pinned entry, or the
    # check above could pass on anything.
    control_plugins = [
        {"name": "pinned", "source": {"ref": "v1.0.0", "path": "plugins/pinned"}},
        {"name": "floating", "source": {"ref": "main", "path": "plugins/floating"}},
    ]
    stamp_on = lambda i: [  # noqa: E731
        {
            "type": "json",
            "path": ".claude-plugin/marketplace.json",
            "jsonpath": f"$.plugins[{i}].version",
        }
    ]
    if not any("(pinned)" in p for p in stamp_problems(stamp_on(0), control_plugins)):
        failures.append(
            "release-please: control failed, a stamp on a pinned marketplace entry was not refused"
        )
    if stamp_problems(stamp_on(1), control_plugins):
        failures.append(
            "release-please: control failed, a stamp on a main-tracking marketplace entry was refused"
        )
    if not any("no marketplace entry tracks main" in p for p in stamp_problems([], [])):
        failures.append("release-please: control failed, an empty allowed set was not refused")
    extras_manifest = ROOT / "manifests" / "ork-extras.json"
    if extras_manifest.is_file():
        v_extras = json.loads(extras_manifest.read_text(encoding="utf-8")).get("version")
        v_core = json.loads((ROOT / "manifests" / "ork.json").read_text(encoding="utf-8")).get(
            "version"
        )
        if v_extras != v_core:
            failures.append(
                f"release-please: manifests/ork-extras.json version {v_extras} != ork {v_core}"
            )


def main() -> int:
    check_marketplace()
    check_release_please()
    if failures:
        print(f"FAIL test-ork-extras-marketplace: {len(failures)} problem(s)")
        for f in failures:
            print(f"  - {f}")
        return 1
    print("PASS test-ork-extras-marketplace: pin and version stamps hold")
    return 0


if __name__ == "__main__":
    sys.exit(main())
