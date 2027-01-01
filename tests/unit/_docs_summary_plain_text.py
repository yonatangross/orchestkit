"""first_prose_line must return plain text (run by test-docs-summary-plain-text.sh).

A page summary lands in frontmatter and in the parent page's list, where MDX
reads `{` as an expression. A 160-char cut inside `feat-{feature-slug}` once
left an unclosed brace and failed test-mdx-compile on the implement pages.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path


def main(gen_path: str) -> int:
    spec = importlib.util.spec_from_file_location("ork_build_docs_generate", gen_path)
    assert spec is not None and spec.loader is not None
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)

    fails: list[str] = []

    # The real shape: the 160-char cut falls inside a braced code span.
    body = (
        "This creates (or switches into): - New branch feat-{feature-slug} from HEAD "
        "(or reuses existing worktree) - Working directory at "
        "`.claude/worktrees/feat-{feature-slug}/` and more text after it."
    )
    out = gen.first_prose_line(body)
    if "{" in out or "}" in out:
        fails.append(f"brace survived the cut: {out!r}")
    if len(out) > 160:
        fails.append(f"summary longer than 160 chars: {len(out)}")

    # Braces are dropped, not the words inside them.
    out = gen.first_prose_line("Run it in `feat-{slug}` first.")
    if out != "Run it in feat-slug first.":
        fails.append(f"brace words lost or wrong: {out!r}")

    # Text with no code markup is unchanged.
    out = gen.first_prose_line("Plain sentence here. Second one.")
    if out != "Plain sentence here.":
        fails.append(f"plain text changed: {out!r}")

    # #5946: the docs show metadata.docs-summary when a skill has one.
    desc = "Call this first when the user asks."
    for meta, want in (
        ({"description": desc, "metadata": {"docs-summary": "Reviews a PR."}}, "Reviews a PR."),
        ({"description": desc, "metadata": {"docs-summary": " "}}, desc),
        ({"description": desc, "metadata": {"version": "1.0.0"}}, desc),
        ({"description": desc}, desc),
        ({}, ""),
    ):
        if (out := gen._reader_summary(meta)) != want:
            fails.append(f"reader summary for {meta!r}: {out!r}")

    # No text for readers may speak to Claude.
    to_claude = re.compile(r"^Call this|\bthe user (asks|wants|says|types)\b")
    root = Path(gen_path).resolve().parents[1]
    skills = root / "src" / "skills"
    data = (root / "docs/site/lib/generated/skills-data.ts").read_text(encoding="utf-8")
    for f in sorted(skills.glob("*/SKILL.md")):
        meta, _ = gen.parse_frontmatter(f.read_text(encoding="utf-8"))
        # generate-docs-data.js must pick the same text for the site's data.
        own = isinstance(meta.get("metadata"), dict) and meta["metadata"].get("docs-summary")
        if own and f'"description": {json.dumps(own, ensure_ascii=False)}' not in data:
            fails.append(f"{f.parent.name}: skills-data.ts does not show its docs-summary")
        if to_claude.search(gen._reader_summary(meta)):
            fails.append(f"{f.parent.name}: the docs summary speaks to Claude, add metadata.docs-summary")

    # The built pages and the site's data, so that one generator call that goes
    # back to `description` turns this red after the next build.
    site = root / "docs" / "site"
    pages = [site / "content/docs/reference/skills/index.mdx", site / "content/docs/reference/skills/review-pr.mdx"]
    pages += sorted((site / "content/docs/skills").rglob("*.mdx"))
    for page in pages:
        if "Call this first when the user" in page.read_text(encoding="utf-8"):
            fails.append(f"{page.relative_to(root)} shows readers the sentence for Claude")
    library = (site / "lib/generated/library-data.ts").read_text(encoding="utf-8")
    if "Call this first when the user" in library:
        fails.append("library-data.ts shows readers the sentence for Claude")
    if '"description": "Call this first' in data:
        fails.append("skills-data.ts: description is the sentence for Claude")
    if '"agentDescription": "Call this first' not in data:
        fails.append("skills-data.ts: agentDescription lost the sentence for Claude")

    for f in fails:
        print(f"FAIL: {f}")
    if fails:
        return 1
    print("PASS: docs summaries are plain text written for readers")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
