"""ork-1130 item 4: archive-candidate metadata on ork-extras skills.

Originally 25 pack skills carried archive-candidate except design-stylecards.
After the 30.11.2026 operator pick, only portless keeps the flag (<100 skills.sh
installs); the other 24 cleared at >=100 installs. Nothing is moved or removed.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / "src" / "skills"

ORIGINALLY_FLAGGED = frozenset(
    {
        "accessibility",
        "agent-orchestration",
        "ai-ui-generation",
        "animation-motion-design",
        "async-jobs",
        "distributed-systems",
        "documentation-patterns",
        "domain-driven-design",
        "figma-design-handoff",
        "golden-dataset",
        "i18n-date-patterns",
        "interaction-patterns",
        "langgraph",
        "llm-integration",
        "mcp-patterns",
        "monitoring-observability",
        "multimodal-llm",
        "portless",
        "rag-retrieval",
        "release-management",
        "responsive-patterns",
        "storybook-testing",
        "ui-components",
        "vite-advanced",
        "zustand-patterns",
    }
)

STILL_FLAGGED = frozenset({"portless"})
CLEARED = ORIGINALLY_FLAGGED - STILL_FLAGGED
ARCHIVE_RE = re.compile(
    r'^\s*archive-candidate:\s*"pending an outside usage signal"\s*$',
    re.MULTILINE,
)


def frontmatter(md: str) -> str:
    if not md.startswith("---\n"):
        return ""
    end = md.find("\n---", 4)
    if end < 0:
        return ""
    return md[4:end]


def has_flag(md: str) -> bool:
    return bool(ARCHIVE_RE.search(frontmatter(md)))


def main() -> int:
    failures: list[str] = []
    flagged: list[str] = []

    for skill_dir in sorted(SKILLS.iterdir()):
        if not skill_dir.is_dir():
            continue
        name = skill_dir.name
        skill_md = skill_dir / "SKILL.md"
        if not skill_md.is_file():
            continue
        md = skill_md.read_text(encoding="utf-8")
        if has_flag(md):
            flagged.append(name)

    if "design-stylecards" in flagged:
        failures.append("design-stylecards must not carry archive-candidate")

    unexpected = set(flagged) - STILL_FLAGGED
    if unexpected:
        failures.append(f"unexpected archive-candidate: {sorted(unexpected)}")

    if STILL_FLAGGED - set(flagged):
        failures.append(f"missing archive-candidate on: {sorted(STILL_FLAGGED - set(flagged))}")

    for name in sorted(CLEARED):
        skill_md = SKILLS / name / "SKILL.md"
        if not skill_md.is_file():
            failures.append(f"missing SKILL.md for cleared skill {name}")
            continue
        if has_flag(skill_md.read_text(encoding="utf-8")):
            failures.append(f"{name} should not carry archive-candidate")

    if failures:
        print("FAIL test-ork-extras-archive-candidate-flag:")
        for msg in failures:
            print(f"  - {msg}")
        return 1

    print(
        "PASS test-ork-extras-archive-candidate-flag: "
        f"1 still flagged (portless), {len(CLEARED)} cleared, design-stylecards clean"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())