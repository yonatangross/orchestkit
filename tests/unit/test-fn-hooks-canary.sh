#!/usr/bin/env bash
# Exercise the real membership check without a Claude installation.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d "${TMPDIR:-/tmp}/fn-hooks-test.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
export PATH="$tmp:$PATH" CANARY_CC_BINARY="$tmp/claude.exe"
cat > "$tmp/claude" <<'CLI'
#!/usr/bin/env bash
case "$*" in
  --version) echo '2.1.348 (Claude Code)' ;;
  "plugin validate "*/tests/fixtures/fn-hooks-canary)
    echo 'canary.ts hooks: tool.call{tool=Bash}, classic.PreToolUse{}, session.start{}, engine.create, prompt.submit{}'
    echo 'canary.ts calls: $.ui.log' ;;
  *) echo '"PreToolUse" is not an event'; exit 1 ;;
esac
CLI
chmod +x "$tmp/claude"

check() {
  local rc=0 out
  out="$(bash scripts/validate-fn-hooks-canary.sh 2>&1)" || rc=$?
  if [[ "$rc" != "$1" || "$out" != *"$2"* ]]; then
    echo "Expected exit $1 and '$2', got $rc and $out" >&2
    exit 1
  fi
}

# Bytes from the 2.1.348 Linux x64 and Darwin arm64 event table.
table='\x09\x00tool.call\x0a\x01tool.judge\x08\x02tool.run\x12\x03classic.PreToolUse\x00'
printf '%b' "$table" > "$CANARY_CC_BINARY"
check 0 'PASS: events and capabilities unchanged'
printf '%b' "${table/tool.call/tool.fake} tool.call" > "$CANARY_CC_BINARY"
check 1 'FAIL: CANNOT OBSERVE membership'
printf '%b' "${table/PreToolUse/PreToolBad} classic.PreToolUse" > "$CANARY_CC_BINARY"
check 1 'FAIL: membership moved'
echo 'event:"tool.call" event:"classic.PreToolUse"' > "$CANARY_CC_BINARY"
check 0 'PASS: events and capabilities unchanged'
echo 'PASS: native and legacy membership, missing control and missing site'
