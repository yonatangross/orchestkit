#!/usr/bin/env bash
# Measure the numbers the "Built for AI agents, too" block prints, from a live origin,
# so a date change is one command (components/agent-readiness-section.tsx).
#
#   bash docs/site/scripts/measure-agent-surfaces.sh [origin]
#
# Prints one line per number and the date the block should say. The block's numbers
# are: llms.txt lines, llms-full.txt lines, sitemap URLs, and how many of those sit
# under /docs/reference/skills/. Each fetch is one GET. It does not edit anything.
set -euo pipefail

ORIGIN="${1:-https://orchestkit.dev}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/measure-agent-surfaces.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

fetch() { # path outfile
  local code
  code="$(curl -sS -o "$TMP/$2" -w '%{http_code}' "$ORIGIN$1")"
  if [[ "$code" != "200" ]]; then
    echo "FAIL: $1 answered $code" >&2
    exit 1
  fi
}

fetch /llms.txt llms.txt
fetch /llms-full.txt llms-full.txt
fetch /sitemap.xml sitemap.xml

lines() { wc -l < "$1" | tr -d '[:space:]'; }
group() { # thousands separator, the way the block prints it
  printf '%s' "$1" | awk '{ n = $0; s = ""; while (length(n) > 3) { s = "," substr(n, length(n) - 2) s; n = substr(n, 1, length(n) - 3) } print n s }'
}

urls="$(grep -o '<loc>' "$TMP/sitemap.xml" | wc -l | tr -d '[:space:]')"
skills="$(grep -o '<loc>[^<]*/docs/reference/skills/' "$TMP/sitemap.xml" | wc -l | tr -d '[:space:]')"

echo "origin:        $ORIGIN"
echo "measured:      $(date -u '+%-d %b %Y %H:%M') UTC"
echo "llms.txt:      $(lines "$TMP/llms.txt") lines"
echo "llms-full.txt: $(group "$(lines "$TMP/llms-full.txt")") lines"
echo "sitemap:       $urls URLs, $skills under /docs/reference/skills/"
