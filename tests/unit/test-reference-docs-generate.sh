#!/usr/bin/env bash
# The generated reference pages: MDX escaping, display dashes, page chunking
# and the command list. (The hook half left with the hooks in 13.0.0.)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
GEN="$PROJECT_ROOT/scripts/_build-docs-generate.py"

python3 - "$GEN" <<'PY'
import importlib.util
import sys
from pathlib import Path

path = Path(sys.argv[1])
spec = importlib.util.spec_from_file_location("docs_gen", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# Inline code renders literally in MDX, so the escapers must leave it alone
# (a visible `$\{VAR\}` on the reference pages, 2026-09-25) and still escape
# the prose around it.
body = mod.sanitize_mdx_body("`${ENV_VAR}` and `<style>` in {x} <foo>")
assert body.startswith("`${ENV_VAR}` and `<style>`"), body
assert "\\{x\\}" in body and "&lt;foo&gt;" in body, body
cell = mod._ref_table_cell("`/goal <c>` a|b {x}")
assert cell == "`/goal <c>` a\\|b \\{x\\}", cell

# HTML comments are invalid MDX; escaped, the SYNCED provenance markers
# printed as page text. Comment-only lines drop, inline comments vanish,
# and a comment inside a code fence or inline code stays as written.
synced = mod.sanitize_mdx_body(
    "<!-- SYNCED from vercel-labs/agent-browser -->\n# Title\n"
    "Text <!-- note --> more\n`<!-- kept -->`\n```html\n<!-- in fence -->\n```"
)
assert "SYNCED" not in synced and "&lt;!--" not in synced, synced
assert synced.startswith("# Title"), synced
assert "Text  more" in synced, synced
assert "`<!-- kept -->`" in synced and "<!-- in fence -->" in synced, synced

# House writing rule (QA #19): generated prose carries no em dash, en dash or
# spaced double hyphen, while fenced code and inline code stay byte-exact.
EM, EN = "\u2014", "\u2013"
DD = "-" * 2  # a prose double hyphen, spelled without typing one
undash = mod.undash_line
assert undash(f"- **`fork`** {EM} Isolated context.") == "- **`fork`**: Isolated context."
assert undash(f"- [Skills](/docs/skills) {EM} the list") == "- [Skills](/docs/skills): the list"
assert undash(f"## search {DD} Find Past Decisions") == "## search: Find Past Decisions"
assert undash(f'title: "Yonyon {EM} the studio"') == 'title: "Yonyon: the studio"'
assert undash(f'description: "Hooks {EM} the runtime."') == 'description: "Hooks, the runtime."'
assert undash(f"a 0{EN}20 score for 2.1.210{EN}212") == "a 0-20 score for 2.1.210-212"
assert undash(f"| `x` | {EM} |") == "| `x` | - |"
assert undash(f"| 1 | Fetch | {DD} |") == "| 1 | Fetch | - |"
assert undash(f"| {DD} | :{DD}: |") == f"| {DD} | :{DD}: |"
assert undash(f"a `b {EM} c` d {EM} e") == f"a `b {EM} c` d, e"
assert undash(f"keep `git checkout {DD} f` and {DD}force") == f"keep `git checkout {DD} f` and {DD}force"
assert undash(f"wrapped at the end {EM}") == "wrapped at the end,"
page = mod.undash_page(f"```\nx {EM} y\n```\nx {EM} y")
assert page == f"```\nx {EM} y\n```\nx, y", page
# A plain (unquoted) YAML value must never gain ": ", or the page fails to
# parse and the dev server 500s on every route (2026-09-25).
fm = mod.undash_page(
    f"---\ntitle: Yonyon {EM} studio\ndescription: One command {EM} the loop\n---\n# T"
)
assert fm == "---\ntitle: Yonyon, studio\ndescription: One command, the loop\n---\n# T", fm
for line in fm.split("\n")[1:3]:
    assert ": " not in line.split(": ", 1)[1], line
quoted = mod.undash_page(f'---\ntitle: "Yonyon {EM} the studio"\n---\n')
assert quoted == '---\ntitle: "Yonyon: the studio"\n---\n', quoted

# QA N02: a chunked file's pages carry no duplicate title heading, and an
# over-budget section's parts say "part N of M" so the title and the
# positional description cannot disagree.
big_row = "| " + "x" * 400 + " |"
entry = {
    "title": "Version Compatibility",
    "frontmatter": {},
    "body": "# CC Matrix\n\nIntro line.\n\n## Feature Matrix\n\n| A |\n|---|\n"
    + "\n".join([big_row] * int(mod.CHUNK_BUDGET / 300))
    + "\n\n## Tail\n\nDone.\n",
}
chunks = mod.chunk_file_sections(entry)
titles = [c[0] for c in chunks]
parts = [t for t in titles if "Feature Matrix (part" in t]
assert len(parts) >= 2, titles
assert all(f"of {len(parts)})" in t for t in parts), titles
for _, _, lines in chunks:
    assert "### Version Compatibility" not in lines, lines[:3]
    assert "# CC Matrix" not in lines, lines[:3]
# Later parts repeat the table header so they still render as a table.
assert chunks[titles.index(parts[1])][2][:2] == ["| A |", "|---|"], chunks[2][2][:2]

# QA #7: the Command Skills page lists every user-invocable skill once and its
# title count is derived, never typed.
import re as _re
import tempfile
root = Path(sys.argv[1]).resolve().parents[1]
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp) / "command-skills.mdx"
    n = mod.generate_command_skills(str(root / "src" / "skills"), str(out), 1)
    page = out.read_text()
    invocable = sorted(
        d.name
        for d in (root / "src" / "skills").iterdir()
        if (d / "SKILL.md").is_file()
        and _re.search(r"^user-invocable:\s*true", (d / "SKILL.md").read_text(), _re.M)
    )
    assert n == len(invocable), (n, len(invocable))
    assert f'title: "{n} Commands You Can Invoke"' in page
    row_pairs = _re.findall(r"^\| \[`/(ork):([a-z0-9-]+)`\]", page, _re.M)
    rows = [slug for _, slug in row_pairs]
    assert sorted(rows) == invocable, set(rows) ^ set(invocable)
    assert ("ork", "conduct") in row_pairs, row_pairs
    assert ("ork", "verify") in row_pairs, "control: a core skill keeps /ork:"
    assert "/ork-extras:" not in page
    assert "\u2014" not in page and "\u2013" not in page

print("ok")
PY

for stale in "$PROJECT_ROOT/docs/site/content/docs/reference/hooks" "$PROJECT_ROOT/plugins/ork/hooks"; do
  if [[ -e "$stale" ]]; then
    echo "$stale came back; no hooks ship since 13.0.0" >&2
    exit 1
  fi
done
