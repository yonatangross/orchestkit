#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 - <<'PY'
from html.parser import HTMLParser
from pathlib import Path


class Rows(HTMLParser):
    """Each button belongs to its nearest row or the immediately preceding sibling."""
    void = set("area base br col embed hr img input link meta param source track wbr".split())

    def __init__(self):
        super().__init__()
        self.stack = []
        self.rows = {}
        self.previous = None

    def handle_starttag(self, tag, attrs):
        # A new paragraph ends the previous one even without a closing tag.
        if tag == "p" and any(name == "p" for name, _ in self.stack):
            self.handle_endtag("p")
        attrs = dict(attrs)
        if tag == "button" and "data-copy" in attrs:
            row = self.previous or next((r for _, r in reversed(self.stack) if r), None)
            if row:
                self.rows[row] = True
        self.previous = None
        row = self.getpos() if "data-actionable" in attrs else None
        if row:
            self.rows[row] = False
        if tag not in self.void:
            self.stack.append((tag, row))

    def handle_data(self, text):
        if text.strip():
            self.previous = None

    def handle_endtag(self, tag):
        self.previous = None
        while self.stack:
            name, row = self.stack.pop()
            if name == tag:
                self.previous = row
                break
            if row:
                self.rows[row] = False  # closed by an ancestor, not its own tag


def check(html):
    parser = Rows()
    parser.feed(html)
    parser.close()
    for _, row in parser.stack:
        if row:
            parser.rows[row] = False
    return len(parser.rows), [pos for pos, found in parser.rows.items() if not found]


button = '<button data-copy>Copy</button>'
row = '<div data-actionable>To: reviewer, check PR #42.</div>'
assert check(row + button) == (1, [])
assert check('<div data-actionable><div>Request</div>' + button + '</div>') == (1, [])
assert check(row) == (1, [(1, 0)])
assert check(row + '<footer>' + button + '</footer>')[1]
assert check(row + '<button data-copy-decision>Copy all</button>')[1]
assert check(row + row + button) == (2, [(1, 0)])
assert check("<p data-actionable>x<p><button data-copy>") == (1, [(1, 0)])

pages = sorted(Path('src/skills').rglob('*.html')) + sorted(Path('src/shared').rglob('*.html'))
pages.append(Path('docs/site/public/lab/copy-at-the-spot.html'))
# A dropped marker must not make a known actionable template pass vacuously.
expected = {'explainer.html': 1, 'triage.html': 1, 'index.template.html': 1,
            'living-plan.template.html': 2, 'decision-router.template.html': 2,
            'copy-at-the-spot.html': 3}
total = 0
for page in pages:
    count, missing = check(page.read_text())
    minimum = expected.get(page.name, int('playground-exemplars' in page.parts))
    if missing or count < minimum:
        raise SystemExit(f'{page}: {count} rows (expected at least {minimum}), missing copy controls at {missing}')
    total += count
print(f'PASS: 7 fixtures, {len(pages)} pages, {total} actionable rows')
PY
