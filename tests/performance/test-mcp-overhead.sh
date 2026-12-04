#!/usr/bin/env bash
# test-mcp-overhead.sh — CI regression gate for MCP scoping (#945, reworked for #3461)
#
# The only real MCP grant on a plugin agent is its `tools:` list. Claude Code
# ignores the `mcpServers:` frontmatter field for plugin agents ("These fields
# are ignored when loading agents from a plugin", code.claude.com/docs/en/sub-agents),
# so this gate derives each agent's servers from `mcp__<server>__*` entries in
# `tools:` (tests/performance/check-agent-mcp-grants.mjs) and asserts on that.
#
# Asserts, per src/agents/*.md:
#   1. The file has YAML frontmatter and a `tools:` list
#   2. Haiku agents grant tools from <= 5 MCP servers
#   3. notebooklm-mcp is granted only to release-engineer and demo-producer
#   4. Every granted server is listed in tests/agents/mcp-servers.manifest.json
#   5. No agent re-adds the dead `mcpServers:` key
#
# Positive and negative controls: tests/performance/fixtures/mcp-overhead/good
# must pass, and each file under .../bad must fail (one per assertion 2 to 5).
# A guard that cannot fail is reported as a failure.
#
# Overridable: AGENTS_DIR=<dir> bash tests/performance/test-mcp-overhead.sh
# Exit 1 on any violation. Runs in CI (ci.yml, tests/performance).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEFAULT_AGENTS="$SCRIPT_DIR/../../src/agents"
AGENTS_DIR="${AGENTS_DIR:-$DEFAULT_AGENTS}"
DEFAULT_MANIFEST="$SCRIPT_DIR/../agents/mcp-servers.manifest.json"
MANIFEST="${MANIFEST:-$DEFAULT_MANIFEST}"
CHECKER="$SCRIPT_DIR/check-agent-mcp-grants.mjs"
FIXTURES="$SCRIPT_DIR/fixtures/mcp-overhead"
FAIL=0

if [[ ! -f "$MANIFEST" ]]; then
  echo "ERROR: manifest not found at $MANIFEST (refusing to run against an assumed server list)" >&2
  exit 1
fi

# check_agent <file>: prints one "FAIL [...]" line per violation on stdout and
# returns 1 when there is at least one.
check_agent() {
  local out
  out="$(node "$CHECKER" "$1" "$MANIFEST")"
  if [[ -n "$out" ]]; then
    printf '%s\n' "$out"
    return 1
  fi
  return 0
}

agent_files=("$AGENTS_DIR"/*.md)
echo "=== MCP Overhead Regression Gate (#945) ==="
echo "Scanning ${#agent_files[@]} files in $AGENTS_DIR (servers derived from tools: grants)..."

scanned=0
for agent_file in "${agent_files[@]}"; do
  agent_name="$(basename "$agent_file" .md)"
  case "$agent_name" in
    README|INDEX|CONTRIBUTING) continue ;;
  esac
  scanned=$((scanned + 1))
  if ! viol="$(check_agent "$agent_file")"; then
    printf '%s\n' "$viol" >&2
    FAIL=1
  fi
done
if [[ "$scanned" -eq 0 ]]; then
  echo "FAIL: scanned zero agents in $AGENTS_DIR; a gate that reads nothing passes nothing" >&2
  FAIL=1
fi

echo "=== controls ==="
for good in "$FIXTURES"/good/*.md; do
  if ctl="$(check_agent "$good")"; then
    echo "OK: positive control $(basename "$good") passes"
  else
    echo "FAIL: positive control $(basename "$good") was rejected; the gate is too strict: $ctl" >&2
    FAIL=1
  fi
done
bad_count=0
for bad in "$FIXTURES"/bad/*.md; do
  bad_count=$((bad_count + 1))
  if ctl="$(check_agent "$bad")"; then
    echo "FAIL: negative control $(basename "$bad") passed; that assertion is dead" >&2
    FAIL=1
  else
    echo "OK: negative control $(basename "$bad") fails as expected ($ctl)"
  fi
done
if [[ "$bad_count" -lt 4 ]]; then
  echo "FAIL: expected 4 negative controls, found $bad_count" >&2
  FAIL=1
fi

if [[ "$FAIL" -eq 0 ]]; then
  echo "PASS: $scanned agents checked on tools: grants only, Haiku agents <= 5 servers, notebooklm scoped, every server listed, no mcpServers key."
  exit 0
else
  echo "FAIL: MCP overhead regression detected. Fix the issues above." >&2
  exit 1
fi
