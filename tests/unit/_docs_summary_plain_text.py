"""first_prose_line must return plain text (run by test-docs-summary-plain-text.sh).

A page summary lands in frontmatter and in the parent page's list, where MDX
reads `{` as an expression. A 160-char cut inside `feat-{feature-slug}` once
left an unclosed brace and failed test-mdx-compile on the implement pages.
"""

from __future__ import annotations

import importlib.util
import sys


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

    for f in fails:
        print(f"FAIL: {f}")
    if fails:
        return 1
    print("PASS: first_prose_line returns brace-free plain text (3 cases)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
