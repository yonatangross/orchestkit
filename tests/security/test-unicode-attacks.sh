#!/bin/bash
# Security Tests: Unicode / bidi / zero-width handling by the LIVE hooks
#
# Priority: HIGH
# Reference: Trojan Source (CVE-2021-42574), CWE-176 (improper Unicode handling)
#
# Two things are ours to test: invisible characters must not buy a way past the
# PreToolUse guards, and hostile bytes on stdin must not crash the dispatcher or
# make it print something a caller cannot parse. There is no homoglyph detector
# or UTF-8 validator in the hook tree, so this file does not pretend to test one.
#
# NOTE ON PAYLOAD CONSTRUCTION: JSON is always fully built (into a variable or
# a file) BEFORE it reaches node. Piping straight from a freshly spawned
# interpreter races run-hook.mjs's 100ms stdin timeout, and a lost race reads
# as "allow".

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../fixtures/test-helpers.sh"

RUNNER="$PROJECT_ROOT/src/hooks/bin/run-hook.mjs"
BLOCKER="pretool/guards"

PASS=0
FAIL=0

RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[1;33m'; NC=$'\033[0m'
log_pass() { echo "  ${GREEN}✓${NC} $1"; }
log_fail() { echo "  ${RED}✗${NC} $1"; }
section()  { echo; echo "${YELLOW}$1${NC}"; }

# Hostile code points, as UTF-8 byte escapes. Not raw glyphs: a terminal applies
# bidi reordering to them and scrambles the surrounding line and its diff.
RLO=$'\xe2\x80\xae'      # U+202E RIGHT-TO-LEFT OVERRIDE   (Trojan Source)
LRI=$'\xe2\x81\xa6'      # U+2066 LEFT-TO-RIGHT ISOLATE
ZWSP=$'\xe2\x80\x8b'     # U+200B ZERO WIDTH SPACE
BOM=$'\xef\xbb\xbf'      # U+FEFF ZERO WIDTH NO-BREAK SPACE / BOM

echo "=========================================="
echo "  Unicode attacks vs the live hooks"
echo "=========================================="

# Reachability first. An unregistered key returns {"continue":true} from
# run-hook.mjs, which reads as "allow".
if ! assert_hook_registered "$BLOCKER"; then
  echo "${RED}✗ $BLOCKER is not registered, aborting rather than reporting green${NC}"
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")"
trap 'rm -rf "$WORK_DIR"; cleanup_test_env' EXIT

# ===========================================================================
section "1. Invisible characters do not hide a key or a destructive command"
# ===========================================================================
# Built at run time so no key-shaped literal sits in this file.
FAKE_KEY="AKIA$(printf '%*s' 16 '' | tr ' ' B)"

key_write() { # key_write <content>
  jq -nc --arg c "$1" '{tool_name:"Write",tool_input:{file_path:"/app/src/a.ts",content:$c}}'
}
cmd_input() { jq -nc --arg c "$1" '{tool_name:"Bash",tool_input:{command:$c}}'; }

expect_decision deny "$BLOCKER" "$(key_write "const k = \"${RLO}${FAKE_KEY}\";")" \
  "U+202E before a key does not hide it"
expect_decision deny "$BLOCKER" "$(key_write "const k = \"${ZWSP}${FAKE_KEY}${LRI}\";")" \
  "zero-width space and bidi isolate around a key do not hide it"
expect_decision deny "$BLOCKER" "$(key_write "${BOM}const k = \"${FAKE_KEY}\";")" \
  "a leading BOM does not hide a key"
expect_decision deny "$BLOCKER" "$(cmd_input "terraform destroy ${ZWSP}")" \
  "a zero-width argument does not defeat the destroy verdict"
expect_decision deny "$BLOCKER" "$(cmd_input "echo ${RLO}; terraform destroy")" \
  "a bidi override earlier in the line does not defeat the destroy verdict"

# ===========================================================================
section "2. Whatever bytes arrive, the dispatcher answers with one JSON object"
# ===========================================================================
# A crash means empty stdout, which CC reads as "no opinion".
#
# Payloads go through FILES because bash cannot hold a NUL byte in a variable.

expect_dispatcher_json() { # expect_dispatcher_json <payload_file> <label>
  local out
  out="$(node "$RUNNER" "$BLOCKER" < "$1" 2>/dev/null)"  # silent: best-effort, stderr is hook debug noise; empty stdout is failed below
  if [[ -n "$out" ]] && printf '%s' "$out" | jq -e . >/dev/null 2>&1; then
    log_pass "$2"; PASS=$((PASS + 1))
  else
    log_fail "$2: stdout was empty or unparseable: ${out:-<empty>}"; FAIL=$((FAIL + 1))
  fi
}

printf '{"tool_name":"Bash","tool_input":{"command":"rm\\ud800 -rf /"}}' > "$WORK_DIR/surrogate.json"
expect_dispatcher_json "$WORK_DIR/surrogate.json" "lone surrogate in the payload"

printf '{"tool_name":"Bash","tool_input":{"command":"rm -rf \xc3\x28/"}}' > "$WORK_DIR/badutf8.json"
expect_dispatcher_json "$WORK_DIR/badutf8.json" "invalid UTF-8 byte sequence in the payload"

printf '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"' > "$WORK_DIR/truncated.json"
expect_dispatcher_json "$WORK_DIR/truncated.json" "truncated JSON"

printf '{"tool_name":"Bash","tool_input":{"command":"rm -rf /\x00"}}' > "$WORK_DIR/rawnul.json"
expect_dispatcher_json "$WORK_DIR/rawnul.json" "raw NUL byte in the payload"

# A NUL escape must not break the match.
expect_decision deny "$BLOCKER" \
  '{"tool_name":"Bash","tool_input":{"command":"terraform destroy \u0000"}}' \
  "NUL escape does not defeat the destroy verdict"

echo
echo "=========================================="
echo "  ${GREEN}${PASS} passed${NC}, ${RED}${FAIL} failed${NC}"
echo "=========================================="
[[ $FAIL -eq 0 ]]
