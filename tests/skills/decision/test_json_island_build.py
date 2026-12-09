"""Build-mode index.html must survive the JSON island scanner.

The detector is section 1 of orchestkit
tests/security/test-json-island-breakout.sh: cut each
application/json island at the first HTML script terminator and
json.loads the body. A non-JSON placeholder fails that parse and is
reported as a breakout. Build mode emits null, which parses.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

from decision_commands import cmd_new

OPEN_RE = re.compile(
    r'<script[^>]*type=["\']application/json["\'][^>]*>',
    re.I,
)
END_RE = re.compile(r"</script[\s/>]", re.I)


def scan_json_islands(root: Path) -> tuple[int, list[str]]:
    """Return (island count, violation lines) using the island scanner."""
    bad: list[str] = []
    islands = 0
    for path in sorted(root.rglob("*.html")):
        text = path.read_text(encoding="utf-8", errors="replace")
        for match in OPEN_RE.finditer(text):
            islands += 1
            rest = text[match.end() :]
            end = END_RE.search(rest)
            rel = path.relative_to(root).as_posix()
            if end is None:
                bad.append(f"{rel} :: island is never terminated")
                continue
            body = rest[: end.start()]
            try:
                json.loads(body)
            except ValueError as exc:
                bad.append(
                    f"{rel} :: island truncated at the tokenizer's first </script ({exc})"
                )
    return islands, bad


def test_fresh_build_mode_page_passes_island_scanner(tmp_path: Path) -> None:
    slug = "island-null"
    rc = cmd_new(
        argparse.Namespace(
            slug=slug,
            category="infra",
                topic=None,
            output_root=str(tmp_path),
            force=False,
        )
    )
    assert rc == 0
    page = tmp_path / slug / "index.html"
    assert page.is_file()
    islands, bad = scan_json_islands(page.parent)
    assert islands >= 1
    assert bad == []
    body = OPEN_RE.split(page.read_text(encoding="utf-8"), maxsplit=1)[1]
    end = END_RE.search(body)
    assert end is not None
    assert json.loads(body[: end.start()]) is None
    assert "island === null" in page.read_text(encoding="utf-8")


def test_shipped_template_has_no_island_violations(tmp_path: Path) -> None:
    template = Path(__file__).resolve().parents[3] / "src" / "skills" / "assess" / "scripts" / "decision" / "templates" / "index.template.html"
    (tmp_path / "index.html").write_text(template.read_text(encoding="utf-8"), encoding="utf-8")
    islands, bad = scan_json_islands(tmp_path)
    assert islands >= 1
    assert bad == []
