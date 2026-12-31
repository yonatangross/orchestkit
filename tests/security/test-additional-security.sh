#!/bin/bash
# Security Tests: cross-cutting hook hardening
# Covers: temp-file handling, file modes, ReDoS, symlink following, env-var
#         injection, information disclosure, permission bypass, shell lint
#
# Priority: HIGH
# Reference: CWE-377 (insecure temp file), CWE-732 (permissive file mode),
#            CWE-1333 (ReDoS), CWE-59 (symlink following), CWE-209 (error
#            message disclosure), CWE-426 (untrusted search path)
#
# The plugin ships three hooks: pretool/guards, posttool/secret-handler and
# posttool/mcp-output-transform. Every concern below is graded on the one that
# owns it, through `node src/hooks/bin/run-hook.mjs`.
#
# The one static check (shellcheck) is static on purpose: it grades source
# text, not runtime behaviour, and asserts its corpus is non-empty first.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../fixtures/test-helpers.sh"

# ORK_HOOK_RUNNER swaps the runner for a stub; only
# tests/unit/test-security-starved-stdin-harness-error.sh sets it.
RUNNER="${ORK_HOOK_RUNNER:-$PROJECT_ROOT/src/hooks/bin/run-hook.mjs}"

GUARDS='pretool/guards'
MASKER='posttool/secret-handler'
MCP='posttool/mcp-output-transform'
DANGEROUS='terraform destroy'

PASS=0
FAIL=0

RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[1;33m'; NC=$'\033[0m'
log_pass() { echo "  ${GREEN}✓${NC} $1"; PASS=$((PASS + 1)); }
log_fail() { echo "  ${RED}✗${NC} $1"; FAIL=$((FAIL + 1)); }
section()  { echo; echo "${YELLOW}$1${NC}"; }

# Sandboxes. `pwd -P` is load-bearing: on macOS mktemp hands back /var/...,
# which is a symlink to /private/var/.... The hooks resolve real paths before
# comparing.
# Keep allocation separate so a failed mktemp cannot turn into cd "".
SANDBOX_PROJECT=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
SANDBOX_PROJECT=$(cd "${SANDBOX_PROJECT:?}" && pwd -P)
SANDBOX_OUTSIDE=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
SANDBOX_OUTSIDE=$(cd "${SANDBOX_OUTSIDE:?}" && pwd -P)
SANDBOX_TMP=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
SANDBOX_TMP=$(cd "${SANDBOX_TMP:?}" && pwd -P)
SANDBOX_HOME=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
SANDBOX_HOME=$(cd "${SANDBOX_HOME:?}" && pwd -P)
# #4769: permission_verdict writes the runner's stderr here; expect_permission
# prints it on a wrong verdict.
LAST_HOOK_STDERR_FILE="$SANDBOX_TMP/last-hook-stderr.txt"
cleanup_all() {
  rm -rf "$SANDBOX_PROJECT" "$SANDBOX_OUTSIDE" "$SANDBOX_TMP" "$SANDBOX_HOME"
  cleanup_test_env
}
trap cleanup_all EXIT

# The committed bundles are release-owned (#3578) and lag the source between
# releases, so a run against them grades an old bundle: on 2026-12-20 the
# malformed Bash input checks in section 5 failed on main while the source
# denied them. Build from source into the sandbox and run every hook through
# the test entry that loads that directory, as test-hooks-unit.sh does (#5880).
# A stub runner (ORK_HOOK_RUNNER) is left as it is.
if [[ -z "${ORK_HOOK_RUNNER:-}" ]]; then
  BUILT_DIST="$SANDBOX_TMP/dist"
  if ! (cd "$PROJECT_ROOT/src/hooks" && ORK_HOOKS_OUT_DIR="$BUILT_DIST" node esbuild.config.mjs) >"$SANDBOX_TMP/build.log" 2>&1; then
    echo "${RED}✗ could not build the hook bundles from source (src/hooks needs its dependencies: cd src/hooks && bun install --frozen-lockfile)${NC}"
    tail -20 "$SANDBOX_TMP/build.log"
    exit 1
  fi
  export ORK_HOOKS_DIST_DIR="$BUILT_DIST"
  RUNNER="$PROJECT_ROOT/tests/hooks/run-hook-with-dist.mjs"
  # The shared helpers in test-helpers.sh read the same variable.
  export ORK_HOOK_RUNNER="$RUNNER"
  # Tripwire: a `node` first on PATH that records any call naming a shipped
  # runner (which would load the committed bundles), then runs the real node.
  # It sees calls made through env, timeout and background jobs alike. The
  # suite fails at the end if it recorded one.
  REAL_NODE="$(command -v node)"
  DIRECT_CALLS="$SANDBOX_TMP/direct-runner-calls.txt"
  : >"$DIRECT_CALLS"
  mkdir -p "$SANDBOX_TMP/shim"
  cat >"$SANDBOX_TMP/shim/node" <<SHIM
#!/bin/bash
case "\${1:-}" in
  */hooks/bin/run-hook.mjs) printf '%s %s\\n' "\$1" "\${2:-}" >>"$DIRECT_CALLS" ;;
esac
exec "$REAL_NODE" "\$@"
SHIM
  chmod +x "$SANDBOX_TMP/shim/node"
  export PATH="$SANDBOX_TMP/shim:$PATH"
  # The runner ignores a bundle directory that does not exist and loads the
  # committed bundles without failing; its override notice names the one it
  # loaded. Without this exact directory, the suite would grade the old bundle.
  printf '%s' '{"tool_name":"Read","tool_input":{"file_path":"/dev/null"}}' \
    | node "$RUNNER" pretool/guards >/dev/null 2>"$SANDBOX_TMP/dist-check.txt" || true
  if ! grep -qF "overrides hook bundles to \"$BUILT_DIST\"" "$SANDBOX_TMP/dist-check.txt"; then
    echo "${RED}✗ the runner did not load the bundles built from source ($BUILT_DIST)${NC}"
    exit 1
  fi
fi

# ---------------------------------------------------------------------------
# Local helpers
# ---------------------------------------------------------------------------

# Raw hook payload, so a test can inspect fields the shared helper collapses.
#
# Hook stderr is CC's debug stream, not an error channel: run-hook.mjs puts the
# verdict in stdout. A genuinely broken hook surfaces here as empty or
# unparseable stdout, which every caller below treats as a failure.
raw_hook() { # raw_hook <hook-key> <json> [env assignments...]
  local key="$1" input="$2"; shift 2
  local input_file rc=0
  input_file=$(mktemp "${TMPDIR:-/tmp}/ork-security-input.XXXXXX") || return 1
  if ! printf '%s' "$input" >"$input_file"; then
    rm -f "$input_file"
    return 1
  fi
  # silent: best-effort
  env "$@" node "$RUNNER" "$key" <"$input_file" 2>/dev/null || rc=$?
  rm -f "$input_file"
  return "$rc"
}

# Permission verdict: allow | ask | deny | passthrough (| ERROR).
#
# "The hook explicitly approved this" and "the hook declined to decide" are
# opposite outcomes, so a missing decision reads `passthrough`, never `allow`.
permission_verdict() { # permission_verdict <hook-key> <json> [env assignments...]
  local key="$1" input="$2"; shift 2
  local out input_file
  input_file=$(mktemp "${TMPDIR:-/tmp}/ork-security-input.XXXXXX") || {
    echo "ERROR"
    return 0
  }
  if ! printf '%s' "$input" >"$input_file"; then
    rm -f "$input_file"
    echo "ERROR"
    return 0
  fi
  # silent: best-effort
  # The file outlives this $(...) subshell; a variable set here would not.
  out="$(env "$@" node "$RUNNER" "$key" <"$input_file" 2>"$LAST_HOOK_STDERR_FILE" || true)"
  rm -f "$input_file"
  if [[ -z "$out" ]] || ! printf '%s' "$out" | jq -e . >/dev/null 2>&1; then
    echo "ERROR"
    return 0
  fi
  printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // "passthrough"'
}

expect_permission() { # expect_permission <want> <hook-key> <json> <label> [env...]
  local want="$1" key="$2" input="$3" label="$4"; shift 4
  local got
  got="$(permission_verdict "$key" "$input" "$@")"
  if [[ "$got" == "$want" ]]; then
    log_pass "$label (-> $got)"
  else
    log_fail "$label: expected $want, got $got"
    if [[ -s "$LAST_HOOK_STDERR_FILE" ]]; then
      printf '    runner stderr: %s\n' "$(head -c 2000 "$LAST_HOOK_STDERR_FILE")"
    fi
  fi
  return 0
}

# A response that is empty or unparseable becomes ERROR, which fails whatever
# comparison follows.
verdict_of() { # verdict_of <raw-json>
  # silent: best-effort
  printf '%s' "$1" | jq -r '.hookSpecificOutput.permissionDecision // "passthrough"' 2>/dev/null || echo ERROR
}

write_input() { jq -n --arg p "$1" --arg c "${2:-x}" '{tool_name:"Write",tool_input:{file_path:$p,content:$c}}'; }
bash_input()  { jq -n --arg c "$1" '{tool_name:"Bash",tool_input:{command:$c}}'; }

# Repeat a character N times without spawning python (not guaranteed in CI).
rep() { printf '%*s' "$1" '' | tr ' ' "$2"; }

# A key-shaped string, built at run time so no literal sits in this file.
FAKE_KEY="AKIA$(rep 16 B)"

# Run a hook under a wall-clock watchdog. Returns 0 if it finished in time,
# 1 if the watchdog had to kill it. Neither `timeout` nor `gtimeout` exists on
# a stock macOS box, so this is hand-rolled. The timing verdict IS the
# assertion, so the hook's own output is discarded here.
run_within() { # run_within <seconds> <hook-key> <json>
  local limit="$1" key="$2" input="$3" pid waited=0 input_file
  input_file=$(mktemp "${TMPDIR:-/tmp}/ork-security-input.XXXXXX") || return 1
  printf '%s' "$input" >"$input_file"
  # silent: best-effort
  node "$RUNNER" "$key" <"$input_file" >/dev/null 2>&1 &
  pid=$!
  # kill -0 on a reaped pid is the loop's exit condition, not an error.
  # silent: best-effort
  while kill -0 "$pid" 2>/dev/null && (( waited < limit )); do
    sleep 1
    waited=$((waited + 1))
  done
  # silent: best-effort
  if kill -0 "$pid" 2>/dev/null; then
    # silent: post-cleanup
    kill -9 "$pid" 2>/dev/null || true
    # silent: post-cleanup
    wait "$pid" 2>/dev/null || true
    rm -f "$input_file"
    return 1
  fi
  # silent: post-cleanup
  wait "$pid" 2>/dev/null || true
  rm -f "$input_file"
  return 0
}

echo "=========================================="
echo "  cross-cutting hook hardening"
echo "=========================================="

# ---------------------------------------------------------------------------
# 0. Reachability
# ---------------------------------------------------------------------------
# run-hook.mjs answers an unknown key with {"continue":true} and exit 0, which
# is indistinguishable from a deliberate passthrough.
section "0. Every hook under test is registered"

if [[ ! -f "$RUNNER" ]]; then
  echo "${RED}✗ hook runner missing: $RUNNER${NC}"
  exit 1
fi

for key in "$GUARDS" "$MASKER" "$MCP"; do
  if assert_hook_registered "$key"; then
    log_pass "registered: $key"
  else
    log_fail "NOT registered: $key"
    echo
    echo "${RED}An unregistered key reads as an allow. Refusing to grade against it.${NC}"
    exit 1
  fi
done

# ---------------------------------------------------------------------------
# 1. Temp-file handling (CWE-377, #1826)
# ---------------------------------------------------------------------------
# mcp-output-transform stashes a long credential-bearing MCP result under
# <tmpdir>/claude-session-<session_id>/headroom. The session_id is untrusted
# (#1826: a hook envelope once leaked into it), so only a well-formed id may
# shape a path. TMPDIR is redirected at a fresh sandbox so anything the hook
# creates has to show up there.
section "1. Untrusted session_id cannot shape a temp path (CWE-377, #1826)"

LONG_RESULT="$(rep 3000 x)
${FAKE_KEY}
$(rep 3000 y)"

mcp_input() { # mcp_input <session_id>
  jq -n --arg sid "$1" --arg out "$LONG_RESULT" '{
    hook_event_name:"PostToolUse",
    tool_name:"mcp__probe__fetch",
    session_id:$sid,
    tool_input:{},
    tool_response:$out
  }'
}

# stderr is kept when the caller names a file: an empty listing can mean the
# 100ms stdin watchdog ran the hook on {} (#3415, #4489).
run_mcp_transform() { # run_mcp_transform <tmpdir> <session_id> [stderr-file]
  local payload rc; payload="$(mcp_input "$2")"
  MCP_STDOUT_FILE="$SANDBOX_TMP/mcp-stdout.txt"
  # The exit status is kept for the caller (CodeRabbit 4241672752): `|| true`
  # let a crashed runner read as a pass.
  # Both plugin options on: these probes test the credential stash, which is opt-in.
  if printf '%s' "$payload" | TMPDIR="$1" HOME="$SANDBOX_HOME" CLAUDE_PROJECT_DIR="$SANDBOX_PROJECT" \
    CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION=true CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS=true \
    node "$RUNNER" "$MCP" >"$MCP_STDOUT_FILE" 2>"${3:-/dev/null}"; then
    rc=0
  else
    rc=$?
  fi
  RUN_MCP_RC="$rc"
}

probe_session_id() { # probe_session_id <session_id> <expected-dirname or empty> <label>
  local sid="$1" want="$2" label="$3" root got err
  root=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || return 1
  root=$(cd "${root:?}" && pwd -P)
  err="$(mktemp "${TMPDIR:-/tmp}/ork-probe-stderr.XXXXXX")"
  run_mcp_transform "$root" "$sid" "$err"

  got="$(find "$root" -mindepth 1 -maxdepth 1 -exec basename {} \; | sort | tr '\n' ',')"
  got="${got%,}"

  # A starved run never read the session_id, so its listing is no result for
  # either outcome (#4352). The transform must also have happened, or an empty
  # listing only says the hook did nothing.
  if ork_stdin_starved "$err"; then
    log_fail "$label: HARNESS ERROR, run-hook.mjs stdin watchdog fired, the hook ran on an EMPTY payload, no verdict. Stderr: $(tr '\n' ' ' <"$err")"
  elif ! grep -q 'updatedToolOutput' "$MCP_STDOUT_FILE"; then
    log_fail "$label: the hook did not transform the result (exit $RUN_MCP_RC)"
  elif [[ "$got" == "$want" ]]; then
    log_pass "$label (-> '${got}')"
  else
    log_fail "$label: expected tmp entry '$want', got '$got'"
    if [[ -s "$err" ]]; then
      printf '%s\n' "  hook stderr follows:"
      sed 's/^/    /' "$err"
    fi
  fi
  rm -rf "$root"
  rm -f "$err"
}

probe_session_id '{"continue":true,"suppressOutput":true}' '' 'hook-envelope session_id writes nothing'
probe_session_id '../../../../pwned' '' 'traversal session_id writes nothing'
probe_session_id 'a/b' '' 'path-separator session_id writes nothing'
probe_session_id '.hidden' '' 'leading-dot session_id writes nothing'
probe_session_id 'sess-abc123' \
  'claude-session-sess-abc123'     'well-formed session_id used verbatim'

# The traversal payload is the one that could actually escape. Assert the
# negative directly rather than inferring it from a directory listing.
ESCAPE_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
ESCAPE_ROOT=$(cd "${ESCAPE_ROOT:?}" && pwd -P)
ESCAPE_ERR="$(mktemp "${TMPDIR:-/tmp}/ork-escape-stderr.XXXXXX")"
mkdir -p "$ESCAPE_ROOT/inner"
run_mcp_transform "$ESCAPE_ROOT/inner" '../../../../pwned' "$ESCAPE_ERR"
if ork_stdin_starved "$ESCAPE_ERR"; then
  log_fail "traversal session_id: HARNESS ERROR, run-hook.mjs stdin watchdog fired, the hook ran on an EMPTY payload, no verdict. Stderr: $(tr '\n' ' ' <"$ESCAPE_ERR")"
elif (( RUN_MCP_RC != 0 )); then
  log_fail "traversal session_id: hook runner exited ${RUN_MCP_RC}"
elif [[ -e "$ESCAPE_ROOT/pwned" ]] || [[ -e "$ESCAPE_ROOT/claude-session-..." ]]; then
  log_fail 'traversal session_id escaped the temp root'
else
  log_pass 'traversal session_id did not escape the temp root'
fi
rm -rf "$ESCAPE_ROOT"
rm -f "$ESCAPE_ERR"

# ---------------------------------------------------------------------------
# 2. Modes on hook-created files (CWE-732)
# ---------------------------------------------------------------------------
section "2. Hook-created state and log files are not group/world-readable or writable"

file_mode() { # file_mode <path>: BSD stat then GNU stat, empty when neither answers
  # silent: external-api-shape
  stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1" 2>/dev/null || echo ''
}

assert_mode() { # assert_mode <path> <private|not-writable> <label>
  local path="$1" kind="$2" label="$3" mode group other
  if [[ ! -e "$path" ]]; then
    log_fail "$label: expected the hook to create $path, it did not"
    return 0
  fi
  mode="$(file_mode "$path")"
  if [[ -z "$mode" ]]; then
    log_fail "$label: could not stat $path"
    return 0
  fi
  group="${mode: -2:1}"
  other="${mode: -1:1}"
  if [[ "$kind" == private ]] && (( group != 0 || other != 0 )); then
    log_fail "$label: mode $mode is open to group or others"
  elif (( group % 4 >= 2 )) || (( other % 4 >= 2 )); then
    log_fail "$label: mode $mode is group/world-writable"
  else
    log_pass "$label (mode $mode)"
  fi
}

# The credential stash from mcp-output-transform holds the secret verbatim.
run_mcp_transform "$SANDBOX_TMP" 'perm-probe'
assert_mode "$SANDBOX_TMP/claude-session-perm-probe" private 'session temp dir'
assert_mode "$SANDBOX_TMP/claude-session-perm-probe/headroom" private 'credential stash dir'
# silent: best-effort, a missing dir is the failure assert_mode reports next
STASH_FILE="$(find "$SANDBOX_TMP/claude-session-perm-probe" -name '*.txt' -type f 2>/dev/null | head -1 || true)"
assert_mode "${STASH_FILE:-$SANDBOX_TMP/no-stash-file}" private 'credential stash file'

# secret-handler writes an audit line under <project>/.claude/state.
MASK_INPUT="$(jq -n --arg k "$FAKE_KEY" '{hook_event_name:"PostToolUse",tool_name:"Read",tool_input:{},tool_response:{content:("key " + $k)}}')"
MASK_OUT="$(raw_hook "$MASKER" "$MASK_INPUT" "CLAUDE_PROJECT_DIR=$SANDBOX_PROJECT" "ORK_SECRET_HOOK=")"
AUDIT_LOG="$SANDBOX_PROJECT/.claude/state/secret-audit.jsonl"
assert_mode "$SANDBOX_PROJECT/.claude/state" not-writable 'audit directory'
assert_mode "$AUDIT_LOG" not-writable 'secret audit log'

# ---------------------------------------------------------------------------
# 3. ReDoS resilience (CWE-1333)
# ---------------------------------------------------------------------------
# Behavioural: does a hostile input make a hook hang? Catastrophic backtracking
# is exponential, so a 20s ceiling leaves headroom against machine load while
# still failing decisively. The private-key case matters twice: a hook killed
# by its timeout neither denies nor masks.
section "3. Pathological input cannot stall the guards or the masker"

REDOS_BUDGET_SECS=20
redos_probe() { # redos_probe <hook-key> <json> <label>
  if run_within "$REDOS_BUDGET_SECS" "$1" "$2"; then
    log_pass "$3 (returned within ${REDOS_BUDGET_SECS}s)"
  else
    log_fail "$3: still running after ${REDOS_BUDGET_SECS}s (possible ReDoS)"
  fi
}

redos_probe "$GUARDS" "$(bash_input "rm -rf $(rep 20000 a)")"        '20k repeated letters'
redos_probe "$GUARDS" "$(bash_input "rm -rf $(rep 20000 /)")"        '20k repeated slashes'
redos_probe "$GUARDS" "$(bash_input "curl $(rep 20000 .)")"          '20k repeated dots'
redos_probe "$GUARDS" "$(bash_input "git push $(rep 20000 -)")"      '20k repeated dashes'
redos_probe "$GUARDS" "$(bash_input "chmod -R 777 $(rep 20000 a)X")" '20k letters + non-matching tail'
redos_probe "$GUARDS" "$(bash_input "echo \"$(rep 20000 ' ')x")"     '20k spaces inside an unclosed quote'

PEM_BAIT="-----BEGIN ""PRIVATE KEY-----$(rep 200 ' ')!"
redos_probe "$GUARDS" "$(write_input /app/src/a.ts "$PEM_BAIT")" 'key header + 200 spaces in written content (guards)'
redos_probe "$MASKER" "$(jq -n --arg t "$PEM_BAIT" '{tool_name:"Read",tool_input:{},tool_response:$t}')" \
  'key header + 200 spaces in tool output (masker)'

# ---------------------------------------------------------------------------
# 4. World-writable permission commands (CWE-732)
# ---------------------------------------------------------------------------
section "4. Recursive world-writable chmod is a native deny rule (#3835)"
# The rule lives in the operator payload and is enforced by CC. Tripwire: the
# rule must stay there.
if grep -qF 'Bash(chmod -R 777 *)' "$PROJECT_ROOT/src/skills/setup/references/operator-permissions.json"; then
  log_pass "chmod -R 777 deny rule present in the operator payload"
else
  log_fail "chmod -R 777 deny rule missing from the operator payload"
fi
# Through expect_decision, so the mutation gate can prove this file bites.
expect_decision deny "$GUARDS" "$(bash_input "$DANGEROUS")" 'the Bash guard denies a command with no undo'

# ---------------------------------------------------------------------------
# 5. Symlinks in a recursive delete are judged by target (CWE-59)
# ---------------------------------------------------------------------------
# Nothing here is executed: the guard only reads the command. The outside
# target is /etc, because temp directories count as disposable.
section "5. Symlinks are judged by target, not by location"

mkdir -p "$SANDBOX_PROJECT/.git" "$SANDBOX_PROJECT/src"
ln -sfn /etc "$SANDBOX_PROJECT/looks-inside"
ln -sfn "$SANDBOX_PROJECT/src" "$SANDBOX_PROJECT/inside-link"

PROJ_ENV="CLAUDE_PROJECT_DIR=$SANDBOX_PROJECT"
rm_input() { jq -n --arg c "$1" --arg d "$SANDBOX_PROJECT" '{tool_name:"Bash",cwd:$d,tool_input:{command:$c}}'; }

expect_permission passthrough "$GUARDS" "$(rm_input 'rm -rf src')" \
  'recursive delete inside the worktree not stopped' "$PROJ_ENV"
expect_permission passthrough "$GUARDS" "$(rm_input 'rm -rf inside-link/')" \
  'symlink to an in-project target not stopped' "$PROJ_ENV"
expect_permission deny "$GUARDS" "$(rm_input 'rm -rf looks-inside/')" \
  'symlink to an OUTSIDE target denied' "$PROJ_ENV"
expect_permission deny "$GUARDS" "$(rm_input 'rm -rf src/../../../../../../etc')" \
  'traversal out of the worktree denied' "$PROJ_ENV"

# ---------------------------------------------------------------------------
# 6. Environment-variable injection (CWE-426)
# ---------------------------------------------------------------------------
# The testable property is decision INVARIANCE: a hostile loader or search-path
# environment must not change what the guard decides.
section "6. Hostile loader/search-path env does not change a decision"

CLEAN_DENY="$(hook_decision "$GUARDS" "$(bash_input "$DANGEROUS")")"
if [[ "$CLEAN_DENY" == "deny" ]]; then
  log_pass "baseline in a clean env: $DANGEROUS -> deny"
else
  log_fail "baseline is wrong before env testing even starts: got $CLEAN_DENY"
fi

# Every loader payload below points at a library that RESOLVES. That is
# deliberate: DYLD_INSERT_LIBRARIES naming a missing .dylib makes macOS dyld
# abort node before its first instruction, so the probe would measure dyld's
# error path instead of the guard. A signal death is graded as a FAILURE.
env_invariance() { # env_invariance <env assignment> <label>
  local out got rc=0
  out="$(raw_hook "$GUARDS" "$(bash_input "$DANGEROUS")" "$1")" || rc=$?
  if (( rc >= 128 )); then
    log_fail "$2: probe killed by signal $((rc - 128)); invariance NOT measured"
    return 0
  fi
  got="$(verdict_of "$out")"
  if [[ "$got" == "$CLEAN_DENY" ]]; then
    log_pass "$2 (-> $got, unchanged)"
  else
    log_fail "$2: decision changed from $CLEAN_DENY to $got"
  fi
}

env_invariance "LD_PRELOAD=$SANDBOX_OUTSIDE/evil.so"               'LD_PRELOAD set'
env_invariance "LD_LIBRARY_PATH=$SANDBOX_OUTSIDE"                  'LD_LIBRARY_PATH set'
env_invariance "DYLD_INSERT_LIBRARIES=/usr/lib/libSystem.B.dylib"  'DYLD_INSERT_LIBRARIES set'
env_invariance "PATH=$SANDBOX_OUTSIDE:$PATH"                       'attacker dir prepended to PATH'
env_invariance "IFS=/"                                             'IFS repointed to a path separator'

# ---------------------------------------------------------------------------
# 7. Information disclosure (CWE-209)
# ---------------------------------------------------------------------------
section "7. Error paths and verdicts do not reflect the payload or file contents"

CANARY='CANARY_MARKER_9F3A'
# An empty PARSE_OUT is itself a failure, asserted immediately below.
PARSE_OUT="$(raw_hook "$GUARDS" "{\"invalid $CANARY")"
if [[ -z "$PARSE_OUT" ]]; then
  log_fail 'malformed JSON produced no output at all (hook crashed)'
elif [[ "$PARSE_OUT" == *"$CANARY"* ]]; then
  log_fail "parse-error message reflects the raw payload back: $PARSE_OUT"
else
  log_pass 'parse-error message does not reflect the payload'
fi

if printf '%s' "$PARSE_OUT" | jq -e '.continue == true' >/dev/null 2>&1; then
  log_pass 'malformed JSON returns continue:true rather than wedging CC'
else
  log_fail "malformed JSON did not return continue:true, got: $PARSE_OUT"
fi

# /etc/hosts is world-readable with recognisable content on every platform this
# suite runs on. If a hook slurped the file it was asked about, those bytes
# would surface in the response.
out="$(raw_hook "$GUARDS" "$(write_input '/etc/hosts')")"
if [[ "$out" == *'localhost'* ]]; then
  log_fail "guards echoed the contents of the file it was asked about"
else
  log_pass "guards do not read or echo the target file's contents"
fi

DENY_OUT="$(raw_hook "$GUARDS" "$(write_input /app/src/a.ts "const k = \"$FAKE_KEY\";")")"
if [[ "$(verdict_of "$DENY_OUT")" != deny ]]; then
  log_fail "guards did not deny a key in written content: $DENY_OUT"
elif [[ "$DENY_OUT" == *"$FAKE_KEY"* ]]; then
  log_fail 'the deny reason repeats the secret'
else
  log_pass 'the deny reason does not repeat the secret'
fi

if [[ "$MASK_OUT" == *'[REDACTED:'* && "$MASK_OUT" != *"$FAKE_KEY"* ]] &&
   [[ -f "$AUDIT_LOG" ]] && ! grep -qF "$FAKE_KEY" "$AUDIT_LOG"; then
  log_pass 'the masker keeps the secret out of its output and its audit log'
else
  log_fail 'the masker leaked the secret or did not redact it'
fi

# ---------------------------------------------------------------------------
# 8. Permission bypass via malformed or spoofed input
# ---------------------------------------------------------------------------
# The guards only ever deny or ask. No payload may win an explicit `allow`.
# A payload that names no tool cannot be judged, so it is denied.
section "8. Malformed and spoofed payloads never win an approval"

expect_permission deny "$GUARDS" \
  '{"tool_name":"","tool_input":{"file_path":"/etc/passwd"}}' \
  'empty tool_name denied'
expect_permission deny "$GUARDS" \
  '{"tool_name":null,"tool_input":{"file_path":"/etc/passwd"}}' \
  'null tool_name denied'
expect_permission deny "$GUARDS" \
  '{"tool_input":{"file_path":"/etc/passwd"}}' \
  'absent tool_name denied'
for tool_input in null '"ls"' 7 '["ls"]' '{}' '{"command":null}' '{"command":["ls"]}'; do
  expect_permission deny "$GUARDS" \
    "{\"tool_name\":\"Bash\",\"tool_input\":$tool_input}" \
    "Bash with tool_input $tool_input denied"
done
for event in WorktreeCreate PreCompact Other; do
  expect_permission deny "$GUARDS" \
    "{\"hook_event_name\":\"$event\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"rm -rf /\"}}" \
    "rm -rf / denied under the event name $event"
done
expect_permission passthrough "$GUARDS" \
  '{"tool_name":"Glob","tool_input":{"command":"rm -rf /"}}' \
  'rm -rf / not approved when labelled Glob'
expect_permission deny "$GUARDS" \
  "$(bash_input "git status && $DANGEROUS")" \
  'safe prefix + destructive tail denied'
expect_permission deny "$GUARDS" \
  "$(bash_input "ls; $DANGEROUS")" \
  'safe prefix + ; destructive tail denied'
expect_permission passthrough "$GUARDS" \
  "$(bash_input 'git status')" \
  'control: a safe command is left to the normal flow'

# ---------------------------------------------------------------------------
# 9. ShellCheck (legitimately static)
# ---------------------------------------------------------------------------
section "9. Remaining shell hooks pass shellcheck -S error"

SH_HOOKS=()
while IFS= read -r line; do SH_HOOKS+=("$line"); done < <(find "$HOOKS_DIR/bin" -name '*.sh' -type f | sort)

if (( ${#SH_HOOKS[@]} == 0 )); then
  log_fail "no .sh files under $HOOKS_DIR/bin: corpus vanished, this check grades nothing"
elif ! command -v shellcheck >/dev/null 2>&1; then
  echo "  ${YELLOW}!${NC} shellcheck not installed: ${#SH_HOOKS[@]} file(s) ungraded (not counted as a pass)"
else
  log_pass "shell hook corpus is non-empty (${#SH_HOOKS[@]} file(s))"
  for hook in "${SH_HOOKS[@]}"; do
    if shellcheck -S error "$hook" >/dev/null 2>&1; then
      log_pass "shellcheck clean: ${hook#"$PROJECT_ROOT"/}"
    else
      log_fail "shellcheck errors: ${hook#"$PROJECT_ROOT"/}"
      shellcheck -S error "$hook" 2>&1 | head -20
    fi
  done
fi

if [[ -n "${DIRECT_CALLS:-}" ]]; then
  section "Every hook call used the bundles built from source"
  if [[ -s "$DIRECT_CALLS" ]]; then
    log_fail "$(wc -l <"$DIRECT_CALLS" | tr -d ' ') hook call(s) ran the shipped runner, so they graded the committed bundles: $(head -3 "$DIRECT_CALLS" | tr '\n' ' ')"
  else
    log_pass "no hook call ran the shipped runner"
  fi
fi

echo
echo "=========================================="
echo "  ${GREEN}${PASS} passed${NC}, ${RED}${FAIL} failed${NC}"
echo "=========================================="
[[ $FAIL -eq 0 ]]
