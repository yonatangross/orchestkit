"""Cursor loads the real ork plugin, not a skill fork."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = ROOT / "plugins" / "ork"
MARKET = ROOT / ".cursor-plugin" / "marketplace.json"


def test_marketplace_points_at_ork() -> None:
    data = json.loads(MARKET.read_text(encoding="utf-8"))
    assert data["name"] == "orchestkit"
    names = [p["name"] for p in data["plugins"]]
    assert names == ["ork"], names
    # Cursor Import Marketplace rejects "./plugins/ork" as invalid_argument.
    # Official cursor/plugins uses bare relative paths (e.g. "third_party/gmail").
    sources = {p["name"]: p["source"] for p in data["plugins"]}
    assert sources == {"ork": "plugins/ork"}, sources


def test_cursor_manifest_is_the_full_plugin() -> None:
    claude = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
    cursor = json.loads((PLUGIN / ".cursor-plugin" / "plugin.json").read_text(encoding="utf-8"))
    assert cursor["name"] == "ork"
    assert cursor["version"] == claude["version"]
    assert cursor["skills"] == "./skills/"
    # #3541: wrappers are a Cursor-only artifact now; CC surfaces skills natively.
    assert cursor["commands"] == "./.cursor-plugin/commands/"
    assert "commands" not in claude
    assert not (PLUGIN / "commands").exists()
    assert (PLUGIN / ".cursor-plugin" / "commands").is_dir()
    assert cursor["agents"] == "./agents/"
    assert "hooks" not in cursor
    assert "mcpServers" not in cursor
    assert (PLUGIN / "skills").is_dir()
    # Core ships all of src/skills, compared by name so equal counts cannot hide
    # wrong membership.
    src = {p.name for p in (ROOT / "src" / "skills").iterdir() if (p / "SKILL.md").is_file()}
    built = {p.name for p in (PLUGIN / "skills").iterdir() if (p / "SKILL.md").is_file()}
    assert src, "src/skills has no skills"
    assert built == src, sorted(built ^ src)


def test_cursor_listing() -> None:
    cursor = json.loads((PLUGIN / ".cursor-plugin" / "plugin.json").read_text(encoding="utf-8"))
    skills = len(list((PLUGIN / "skills").glob("*/SKILL.md")))
    agents = len(list((PLUGIN / "agents").glob("*.md")))
    counts = f"{skills} skills and {agents} agents"
    assert not re.search(r"hook|block|mask", cursor["description"], re.I)
    assert cursor["description"] == (
        f"{counts} for planning, building, reviewing and shipping software in Cursor. "
        "Free and open source, MIT licence."
    )
    assert (PLUGIN / cursor["logo"]).is_file()
    assert cursor["license"] == "MIT"
    assert (PLUGIN / "LICENSE").read_bytes() == (ROOT / "LICENSE").read_bytes()
    readme = (PLUGIN / "README.md").read_text(encoding="utf-8")
    assert counts in readme
    assert len(re.sub(r"```.*?```|`[^`]*`", "", readme, flags=re.S).split()) >= 40
    assert "hooks do not run in Cursor" in readme
    examples = set(re.findall(r"`/([a-z-]+)", readme))
    assert len(examples) >= 3
    for name in examples:
        assert (PLUGIN / ".cursor-plugin" / "commands" / f"{name}.md").is_file(), name


def test_no_thin_cursor_fork() -> None:
    assert not (ROOT / "plugins" / "ork-cursor").exists()
    assert not (ROOT / "src" / "cursor").exists()


if __name__ == "__main__":
    test_marketplace_points_at_ork()
    test_cursor_manifest_is_the_full_plugin()
    test_cursor_listing()
    test_no_thin_cursor_fork()
    print("PASS: Cursor marketplace loads the full ork plugin")
