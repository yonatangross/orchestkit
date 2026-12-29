#!/bin/bash
# Unit tests for estate sweep T2: skill scripts under `set -e`.
#
# Finding (a) page-serve: `out="$(cmd)"; rc=$?` under errexit exits on cmd
#   failure BEFORE the rc capture runs, so status.sh violated its documented
#   "exit 0 always" contract and serve.sh leaked the python http.server when
#   `portless alias` failed. Seven sites across serve.sh, status.sh, stop.sh.
# Finding (b) implement/worktree-setup.sh: cleanup used `git diff --quiet`,
#   which cannot see untracked files, then force-removed the worktree with no
#   prompt; the existence check was a substring match.
# Finding (c) dev/boot.sh: `--live` with no value died on `shift 2`, and a
#   failing `tailscale status` (or monorepo `portless list`) aborted after the
#   wrapped dev server started but before dev-stack.json was written.
#
# Stubs on PATH make every external dependency deterministic: portless modes
# (ok / alias-fail / list-fail), curl always failing transport, tailscale down,
# installed wait-on succeeding, agent-browser present.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
SERVE_SH="${PROJECT_ROOT}/src/skills/page-serve/scripts/serve.sh"
STATUS_SH="${PROJECT_ROOT}/src/skills/page-serve/scripts/status.sh"
STOP_SH="${PROJECT_ROOT}/src/skills/page-serve/scripts/stop.sh"
WT_SH="${PROJECT_ROOT}/src/skills/implement/scripts/worktree-setup.sh"
BOOT_SH="${PROJECT_ROOT}/src/skills/dev/scripts/boot.sh"
unset ORK_DEV_WAIT_SECONDS

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

TESTS_PASSED=0
TESTS_FAILED=0
FAILED_NAMES=()

log_pass() { echo -e "${GREEN}✓${NC} $1"; TESTS_PASSED=$((TESTS_PASSED + 1)); }
log_fail() { echo -e "${RED}✗${NC} $1"; TESTS_FAILED=$((TESTS_FAILED + 1)); FAILED_NAMES+=("$1"); }

TMP_BASE="$(mktemp -d "${TMPDIR:-/tmp}/ork-errexit.XXXXXX")"

# Git isolation: the fixture repos commit, and a developer's global config may
# sign every commit (commit.gpgsign + an ssh signer such as 1Password). A locked
# signer then fails the commit and this test, so the result would depend on the
# machine, not the code. Every git call here reads only the helper's config.
# shellcheck source=SCRIPTDIR/../fixtures/git-isolate.sh
source "${SCRIPT_DIR}/../fixtures/git-isolate.sh"
git_isolate "${TMP_BASE}"
STUB_DIR="${TMP_BASE}/stubs"
PIDS_FILE="${TMP_BASE}/stub-pids"
mkdir -p "${STUB_DIR}"

REAL_JQ="$(command -v jq || true)"

# Kill any stubbed long-running children (python http.server, portless wrapper
# sleepers) that a buggy script may have leaked, then remove the temp tree.
cleanup() {
  if [[ -f "${PIDS_FILE}" ]]; then
    while IFS= read -r p; do
      if [[ -n "${p}" ]] && kill -0 "${p}" 2>/dev/null; then
        kill "${p}" 2>/dev/null || true
      fi
    done < "${PIDS_FILE}"
  fi
  rm -rf "${TMP_BASE}"
}
trap cleanup EXIT

# ── Stubs ────────────────────────────────────────────────────────────────────

cat > "${STUB_DIR}/portless" <<'EOF'
#!/usr/bin/env bash
# STUB_PORTLESS_MODE: ok | alias-fail | list-fail
mode="${STUB_PORTLESS_MODE:-ok}"
case "$1" in
  service) echo "Proxy on 443: responding"; exit 0 ;;
  list)    [[ "${mode}" == "list-fail" ]] && exit 1; exit 0 ;;
  get)     echo "https://$2.localhost"; exit 0 ;;
  proxy)   exit 0 ;;
  alias)
    if [[ "${mode}" == "alias-fail" ]]; then
      echo "stub: alias backend down" >&2
      exit 1
    fi
    exit 0 ;;
  *)
    # Wrapped form (portless [flags] <slug> <mgr> run dev): stay alive like a
    # real dev server wrapper so tests can reap us by pid.
    echo $$ >> "${STUB_PIDS:-/dev/null}" 2>/dev/null || true
    exec sleep 300 ;;
esac
EOF
chmod +x "${STUB_DIR}/portless"

cat > "${STUB_DIR}/curl" <<'EOF'
#!/usr/bin/env bash
# Forced transport failure: http_code 000 on stdout, exit 7 (connect failed).
printf '000'
exit 7
EOF
chmod +x "${STUB_DIR}/curl"

cat > "${STUB_DIR}/tailscale" <<'EOF'
#!/usr/bin/env bash
# tailscaled unreachable: every subcommand fails.
exit 1
EOF
chmod +x "${STUB_DIR}/tailscale"

cat > "${STUB_DIR}/wait-on" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == "--timeout" && -n "$3" ]] || exit 1
printf '%s\n' "$2" > "${CLAUDE_PROJECT_DIR}/used-path"
exit "${STUB_WAIT_RC:-0}"
EOF
chmod +x "${STUB_DIR}/wait-on"

cat > "${STUB_DIR}/agent-browser" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "${STUB_DIR}/agent-browser"

# ── Helpers ──────────────────────────────────────────────────────────────────

# A pid that is guaranteed dead by the time the caller uses it.
dead_pid() {
  (exit 0) &
  local p=$!
  wait "${p}" 2>/dev/null || true
  printf '%s' "${p}"
}

# Write a page-serve state file: make_state <project_dir> <name> <pid>
make_state() {
  local dir="$1" name="$2" pid="$3"
  mkdir -p "${dir}/.claude/state/page-serve"
  python3 - "$name" "$pid" \
    > "${dir}/.claude/state/page-serve/${name}.json" <<'PY'
import json, sys
name, pid = sys.argv[1], int(sys.argv[2])
print(json.dumps({"name": name, "root": "/tmp", "file": "x.html", "port": 1,
                  "pid": pid, "url": f"https://{name}.localhost/x.html",
                  "started_at": "2026-01-01T00:00:00Z"}))
PY
}

# Print the pid(s) of any http.server process rooted at the given directory.
# Matches on the process cwd, not the command line, so pre-existing servers
# from other sessions cannot produce a false positive.
leaked_server_pids() {
  local root_phys p d
  root_phys="$(cd "$1" && pwd -P)"
  for p in $(pgrep -f "http\.server" 2>/dev/null || true); do
    if [[ -d "/proc/${p}" ]]; then
      d=$(readlink "/proc/${p}/cwd" 2>/dev/null || true)
    else
      d=$(lsof -a -p "${p}" -d cwd -Fn 2>/dev/null | awk '/^n/{print substr($0,2); exit}')
    fi
    [[ "${d}" == "${root_phys}" ]] && printf '%s\n' "${p}"
  done
  return 0
}

make_repo() {
  local dir="$1"
  mkdir -p "${dir}"
  git -C "${dir}" init -q
  git -C "${dir}" -c user.email=t@t.t -c user.name=t commit -qm init --allow-empty
}

kill_stub_pids() {
  if [[ -f "${PIDS_FILE}" ]]; then
    while IFS= read -r p; do
      if [[ -n "${p}" ]] && kill -0 "${p}" 2>/dev/null; then
        kill "${p}" 2>/dev/null || true
      fi
    done < "${PIDS_FILE}"
    : > "${PIDS_FILE}"
  fi
}

require_tools() {
  local missing=()
  command -v python3 >/dev/null 2>&1 || missing+=("python3")
  command -v git     >/dev/null 2>&1 || missing+=("git")
  command -v pgrep   >/dev/null 2>&1 || missing+=("pgrep")
  [[ -n "${REAL_JQ}" ]] || missing+=("jq")
  if [[ "${#missing[@]}" -gt 0 ]]; then
    echo "FATAL: required tools missing: ${missing[*]}" >&2
    exit 1
  fi
}

# ── Finding (a): page-serve rc captures under set -e ─────────────────────────

# status.sh documents "Exit codes: 0 always". With a state file whose pid is
# dead and curl failing, the unguarded `code="$(curl ...)"` used to trip
# errexit before the row printed.
test_status_dead_pid_exits_zero() {
  local proj="${TMP_BASE}/a1-proj"
  mkdir -p "${proj}"
  make_state "${proj}" alpha "$(dead_pid)"
  make_state "${proj}" beta  "$(dead_pid)"
  local out rc=0 rows
  out=$(PATH="${STUB_DIR}:$PATH" CLAUDE_PROJECT_DIR="${proj}" \
        bash "${STATUS_SH}" 2>&1) || rc=$?
  rows=$(printf '%s\n' "${out}" | grep -c 'http=' || true)
  if [[ "${rc}" == "0" && "${rows}" == "2" ]]; then
    log_pass "status.sh: dead pids exit 0 with one row per page"
  else
    log_fail "status.sh dead-pid run (rc=${rc}, rows=${rows}): ${out:0:200}"
  fi
}

# serve.sh: when `portless alias` fails, the script must kill the http.server
# it just started. Under the old `out="$(cmd)"; rc=$?` form errexit fired on
# the assignment, skipping the kill and leaking the child.
test_serve_alias_failure_no_leak() {
  local proj="${TMP_BASE}/a2-proj"
  mkdir -p "${proj}"
  echo '<h1>hi</h1>' > "${proj}/page.html"
  local out rc=0
  out=$(STUB_PORTLESS_MODE=alias-fail STUB_PIDS="${PIDS_FILE}" \
        PATH="${STUB_DIR}:$PATH" CLAUDE_PROJECT_DIR="${proj}" \
        bash "${SERVE_SH}" "${proj}/page.html" --name t2leak --no-screenshot 2>&1) || rc=$?
  local leaked p
  leaked=$(leaked_server_pids "${proj}")
  for p in ${leaked}; do kill "${p}" 2>/dev/null || true; done
  if [[ "${rc}" == "2" && -z "${leaked}" && "${out}" == *"portless alias"* ]]; then
    log_pass "serve.sh: failing portless alias exits 2, kills the http.server"
  else
    log_fail "serve.sh alias-fail (rc=${rc}, leaked=${leaked:-none}): ${out:0:200}"
  fi
}

# stop.sh: a failing `portless alias --remove` must not abort the teardown;
# the function reports the rc and continues to the pid/state cleanup.
test_stop_alias_failure_continues() {
  local proj="${TMP_BASE}/a3-proj"
  make_state "${proj}" ghost "$(dead_pid)"
  local out rc=0
  out=$(STUB_PORTLESS_MODE=alias-fail PATH="${STUB_DIR}:$PATH" \
        CLAUDE_PROJECT_DIR="${proj}" bash "${STOP_SH}" ghost 2>&1) || rc=$?
  if [[ "${rc}" == "0" && "${out}" == *"stopped=ghost"* ]]; then
    log_pass "stop.sh: failing alias remove still completes teardown (rc=0)"
  else
    log_fail "stop.sh alias-fail (rc=${rc}): ${out:0:200}"
  fi
}

# ── Finding (b): worktree-setup.sh cleanup ───────────────────────────────────

# Untracked files are invisible to `git diff --quiet`; the old guard skipped
# the prompt entirely and `--force` deleted them. With the porcelain guard an
# untracked file must trigger the prompt, and "n" must abort.
test_cleanup_untracked_blocks_without_confirm() {
  local repo="${TMP_BASE}/b1repo"
  make_repo "${repo}"
  git -C "${repo}" worktree add -q -b feature/feat "../b1repo-feat" >/dev/null 2>&1
  local wt="${TMP_BASE}/b1repo-feat"
  echo scratch > "${wt}/untracked.txt"
  local out rc=0
  out=$(cd "${repo}" && printf 'n\n' | bash "${WT_SH}" cleanup feat 2>&1) || rc=$?
  if [[ "${rc}" != "0" && -d "${wt}" && -f "${wt}/untracked.txt" ]]; then
    log_pass "worktree-setup: untracked-only changes block cleanup on 'n'"
  else
    log_fail "worktree-setup untracked (rc=${rc}, dir=$([[ -d ${wt} ]] && echo present || echo gone)): ${out:0:200}"
  fi
  [[ -d "${wt}" ]] && git -C "${repo}" worktree remove "${wt}" --force >/dev/null 2>&1 || true
}

# A clean worktree must be removed without --force and without the discard
# prompt (only the branch prompt, answered "n").
test_cleanup_clean_removes() {
  local repo="${TMP_BASE}/b2repo"
  make_repo "${repo}"
  git -C "${repo}" worktree add -q -b feature/feat "../b2repo-feat" >/dev/null 2>&1
  local wt="${TMP_BASE}/b2repo-feat"
  local out rc=0
  out=$(cd "${repo}" && printf 'n\n' | bash "${WT_SH}" cleanup feat 2>&1) || rc=$?
  if [[ "${rc}" == "0" && ! -d "${wt}" ]]; then
    log_pass "worktree-setup: clean worktree removed without force"
  else
    log_fail "worktree-setup clean cleanup (rc=${rc}, dir=$([[ -d ${wt} ]] && echo present || echo gone)): ${out:0:200}"
  fi
}

# Confirmed discard ("y" then "n" for the branch) removes even a dirty tree.
test_cleanup_dirty_confirmed_removes() {
  local repo="${TMP_BASE}/b3repo"
  make_repo "${repo}"
  git -C "${repo}" worktree add -q -b feature/feat "../b3repo-feat" >/dev/null 2>&1
  local wt="${TMP_BASE}/b3repo-feat"
  echo scratch > "${wt}/untracked.txt"
  local out rc=0
  out=$(cd "${repo}" && printf 'y\nn\n' | bash "${WT_SH}" cleanup feat 2>&1) || rc=$?
  if [[ "${rc}" == "0" && ! -d "${wt}" ]]; then
    log_pass "worktree-setup: confirmed discard removes dirty worktree"
  else
    log_fail "worktree-setup confirmed cleanup (rc=${rc}, dir=$([[ -d ${wt} ]] && echo present || echo gone)): ${out:0:200}"
  fi
  [[ -d "${wt}" ]] && git -C "${repo}" worktree remove "${wt}" --force >/dev/null 2>&1 || true
}

# ── Finding (c): dev/boot.sh ─────────────────────────────────────────────────

# boot.sh deliberately short-circuits under CI=1, so the cases below strip CI
# and GITHUB_ACTIONS from the boot invocation itself; the rest of this suite
# still runs under whatever CI env the caller exports.

# `--live` with no value must fall back to the documented 4h default. The old
# `shift 2` died with "shift count out of range" when --live was the last arg.
# The tailscale stub fails here too, so this run also proves a dead tailscaled
# no longer aborts the boot after the wrapper started.
test_boot_live_no_value_defaults() {
  local proj="${TMP_BASE}/c1-proj"
  mkdir -p "${proj}"
  echo '{"name":"x"}' > "${proj}/package.json"
  : > "${PIDS_FILE}"
  local out rc=0
  out=$(STUB_PORTLESS_MODE=list-fail STUB_PIDS="${PIDS_FILE}" \
        PATH="${STUB_DIR}:$PATH" CLAUDE_PROJECT_DIR="${proj}" \
        env -u CI -u GITHUB_ACTIONS bash "${BOOT_SH}" --live 2>&1) || rc=$?
  local sf="${proj}/.claude/state/dev-stack.json" mode="" exp="" ts=""
  if [[ -f "${sf}" ]]; then
    mode=$(jq -r '.share.mode // ""' "${sf}")
    exp=$(jq -r '.share.expiresAt // ""' "${sf}")
    ts=$(jq -r '.share.tailscaleUrl // ""' "${sf}")
  fi
  kill_stub_pids
  if [[ "${rc}" == "0" && "${mode}" == "funnel" && -n "${exp}" && -z "${ts}" && "$(cat "${proj}/used-path")" == 120000 ]]; then
    log_pass "boot.sh: '--live' alone boots, defaults 4h, survives tailscale down"
  else
    log_fail "boot.sh --live (rc=${rc}, state=$([[ -f ${sf} ]] && echo written || echo missing), mode=${mode}, exp=${exp:-none}): ${out:0:300}"
  fi
}

# `--live 2` must still honor the explicit value (expiry about 2h out).
test_boot_live_explicit_value() {
  local proj="${TMP_BASE}/c2-proj"
  mkdir -p "${proj}/node_modules/.bin"
  # The project binary must win even with another wait-on on PATH.
  cat > "${proj}/node_modules/.bin/wait-on" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == "--timeout" && "$2" == 120000 && -n "$3" ]] || exit 1
touch "${CLAUDE_PROJECT_DIR}/waited"
EOF
  chmod +x "${proj}/node_modules/.bin/wait-on"
  echo '{"name":"x"}' > "${proj}/package.json"
  : > "${PIDS_FILE}"
  local out rc=0
  out=$(STUB_PORTLESS_MODE=list-fail STUB_PIDS="${PIDS_FILE}" \
        PATH="${STUB_DIR}:$PATH" CLAUDE_PROJECT_DIR="${proj}" \
        env -u CI -u GITHUB_ACTIONS bash "${BOOT_SH}" --live 2 2>&1) || rc=$?
  local sf="${proj}/.claude/state/dev-stack.json" exp="" diff=999999
  if [[ -f "${sf}" ]]; then
    exp=$(jq -r '.share.expiresAt // ""' "${sf}")
  fi
  kill_stub_pids
  if [[ -n "${exp}" ]]; then
    diff=$(python3 - "$exp" <<'PY'
import sys, datetime
exp = datetime.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00")).timestamp()
now = datetime.datetime.now(datetime.timezone.utc).timestamp()
print(int(abs(exp - now - 7200)))
PY
)
  fi
  if [[ "${rc}" == "0" && -f "${sf}" && -f "${proj}/waited" && "${diff}" -lt 300 ]]; then
    log_pass "boot.sh: '--live 2' boots with a 2h expiry"
  else
    log_fail "boot.sh --live 2 (rc=${rc}, exp=${exp:-none}, skew=${diff}s): ${out:0:300}"
  fi
}

# A failed probe must stop boot, retain the requested deadline in the message,
# and leave no running-stack state. The marker records the actual CLI argument.
test_boot_wait_failure() {
  local value="$1" seconds="$2" warnings="$3" proj="${TMP_BASE}/wait-$1"
  local out rc=0 actual
  mkdir -p "$proj"
  echo '{"name":"x"}' > "$proj/package.json"
  : > "$PIDS_FILE"
  out=$(env -u CI -u GITHUB_ACTIONS PATH="$STUB_DIR:$PATH" STUB_PIDS="$PIDS_FILE" \
        ORK_DEV_WAIT_SECONDS="$value" STUB_WAIT_RC=1 CLAUDE_PROJECT_DIR="$proj" \
        bash "$BOOT_SH" 2>&1) || rc=$?
  kill_stub_pids
  actual=$(grep -c 'Invalid ORK_DEV_WAIT_SECONDS' <<<"$out" || true)
  if [[ "$rc" == 1 && "$actual" == "$warnings" && "$out" == *"did not respond in ${seconds}s"* &&
        ! -e "$proj/.claude/state/dev-stack.json" && "$(cat "$proj/used-path")" == "${seconds}000" ]]; then
    log_pass "boot.sh: wait-on failure with '$value' uses ${seconds}s and warns $warnings time(s)"
  else
    log_fail "boot.sh: timeout '$value' (rc=$rc): $out"
  fi
}

# Limit PATH to fixture tools so a globally installed wait-on cannot hide the fallback.
# $1 = answer (0-based call number from which curl succeeds, or "never"), $2 = expected exit code.
test_boot_curl_fallback() {
  local proj="${TMP_BASE}/fallback-$1" bin="${TMP_BASE}/fallback-bin-$1" tool out rc=0 calls state=absent want=absent
  mkdir -p "$proj" "$bin"
  echo '{"name":"x"}' > "$proj/package.json"
  for tool in bash dirname mkdir jq git tr cut grep head seq sleep date mv touch wc; do
    ln -s "$(command -v "$tool")" "$bin/$tool"
  done
  ln -s "$STUB_DIR/agent-browser" "$bin/agent-browser"
  ln -s "$STUB_DIR/portless" "$bin/portless"
  # Any launcher call is a failure: boot must not download a package.
  cat > "$bin/npx" <<'EOF'
#!/usr/bin/env bash
touch "${CLAUDE_PROJECT_DIR}/used-npx"
EOF
  cat > "$bin/curl" <<'EOF'
#!/usr/bin/env bash
[[ "${!#}" == "https://dev.localhost" ]] || exit 1
printf 'x' >> "${CLAUDE_PROJECT_DIR}/curl-calls"
[[ "${STUB_CURL_OK_AFTER}" != never ]] || exit 7
(( $(wc -c < "${CLAUDE_PROJECT_DIR}/curl-calls") > STUB_CURL_OK_AFTER )) || exit 7
printf 200
EOF
  chmod +x "$bin/npx" "$bin/curl"
  : > "$PIDS_FILE"
  out=$(env -u CI -u GITHUB_ACTIONS PATH="$bin" STUB_PIDS="$PIDS_FILE" STUB_CURL_OK_AFTER="$1" \
        ORK_DEV_WAIT_SECONDS=3 CLAUDE_PROJECT_DIR="$proj" bash "$BOOT_SH" 2>&1) || rc=$?
  kill_stub_pids
  calls=$(wc -c < "$proj/curl-calls" 2>/dev/null || echo 0)
  [[ -f "$proj/.claude/state/dev-stack.json" ]] && state=written
  [[ "$2" == 0 ]] && want=written
  if [[ "$rc" == "$2" && "$state" == "$want" && "$calls" -ge 2 && ! -e "$proj/used-npx" ]]; then
    log_pass "boot.sh: curl fallback, server up after $1 failed polls: exit $2, no package launcher"
  else
    log_fail "boot.sh fallback (rc=$rc): ${out:0:400}"
  fi
}

# The curl fallback against real HTTP answers. $2 of each case is the expected
# exit code. Check elapsed time for single stalls. For a retry, check the
# remaining budget passed to real curl and its actual timeout result.
test_wait_with_curl_http() {
  local dir="${TMP_BASE}/http" port case path want limit rc start took bad=""
  mkdir -p "$dir"
  cat > "$dir/server.py" <<'EOF'
import http.server, sys, time
class H(http.server.BaseHTTPRequestHandler):
    tried = False
    def do_GET(self):
        code, headers, wait = {
            "/ok": (200, {}, 0), "/moved": (302, {"Location": "/ok"}, 0),
            "/bare302": (302, {}, 0), "/unchanged": (304, {}, 0),
            "/missing": (404, {}, 0), "/broken": (500, {}, 0),
            "/late": (200, {}, 4), "/retry": (200, {}, 4) if H.tried else (503, {}, 0.62), "/loop": (302, {"Location": "/loop"}, 0),
        }[self.path]
        if self.path == "/retry": H.tried = True
        time.sleep(wait)
        self.send_response(code)
        for k, v in headers.items(): self.send_header(k, v)
        self.send_header("Content-Length", "0"); self.end_headers()
    def log_message(self, *a): pass
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(sys.argv[1], "w").write(str(server.server_port))
server.serve_forever()
EOF
  sed -n '/^wait_with_curl()/,/^}/p' "$BOOT_SH" > "$dir/wait.sh"
  # A 503 near a whole-second boundary can leave no retry at all. In a
  # separate Bash, unset SECONDS to make it an ordinary variable. Advance
  # one tick per poll sleep. Both HTTP requests still use the real server.
  cat > "$dir/retry.sh" <<'EOF'
set -euo pipefail
source "$1"
trace=$3
unset SECONDS
SECONDS=0
sleep() {
  [[ "$*" == 1 && "$SECONDS" -lt 2 ]] || exit 2
  SECONDS=$((SECONDS + 1))
}
curl() {
  local limit=missing status=0 code arg previous=""
  # Without the poll sleep the fixture clock never advances. Stop the
  # retry script itself, since curl runs inside a command substitution.
  local calls
  if ! calls=$(wc -l < "$trace") || [[ "$calls" -ge 2 ]]; then
    kill -TERM "$$"
    return 2
  fi
  for arg in "$@"; do
    if [[ "$previous" == --max-time ]]; then limit=$arg; fi
    previous=$arg
  done
  code=$(command curl "$@") || status=$?
  printf '%s %s %s\n' "$limit" "$status" "$code" >> "$trace" || { kill -TERM "$$"; return 2; }
  printf '%s' "$code"
  return "$status"
}
wait_with_curl "$2" 2000
EOF
  python3 "$dir/server.py" "$dir/port" >/dev/null 2>&1 &
  local server=$!
  for _ in $(seq 50); do [[ -s "$dir/port" ]] && break; sleep 0.1; done
  port=$(cat "$dir/port")
  for case in /ok:0 /moved:0 /bare302:1 /unchanged:1 /missing:1 /broken:1 /late:1 /retry:1 /loop:1 refused:1; do
    path="${case%:*}" want="${case#*:}" rc=0 start=$SECONDS
    if [[ "$path" == refused ]]; then path="http://127.0.0.1:1/"; else path="http://127.0.0.1:${port}${path}"; fi
    if [[ "$case" == /retry:1 ]]; then
      : > "$dir/retry.log"
      /bin/bash "$dir/retry.sh" "$dir/wait.sh" "$path" "$dir/retry.log" 2>/dev/null || rc=$?
      local trace
      trace=$(cat "$dir/retry.log")
      [[ "$rc" == "$want" && "$trace" == $'2 0 503\n1 28 000' ]] || bad+=" ${case}(rc=$rc, limits/status/http=$trace)"
      continue
    fi
    /bin/bash -c 'set -euo pipefail; source "$1"; wait_with_curl "$2" 2000' _ "$dir/wait.sh" "$path" 2>/dev/null || rc=$?
    took=$((SECONDS - start))
    [[ "$rc" == "$want" && "$took" -le 3 ]] || bad+=" ${case}(rc=${rc},${took}s)"
  done
  kill "$server" 2>/dev/null || true
  if [[ -s "$dir/wait.sh" && -n "$port" && -z "$bad" ]]; then
    log_pass "boot.sh: curl fallback accepts only a final 2xx and keeps its time limit"
  else
    log_fail "boot.sh curl fallback over HTTP:${bad:- setup failed}"
  fi
}

# --fix names the patch command and never runs it.
test_scan_fix_runs_nothing() {
  local dir="${TMP_BASE}/scan" out rc=0
  mkdir -p "$dir/bin"
  : > "$dir/package-lock.json"; : > "$dir/requirements.txt"
  for tool in npm pip-audit; do
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s $*" >> "%s/calls"\n' "$tool" "$dir" > "$dir/bin/$tool"
    chmod +x "$dir/bin/$tool"
  done
  out=$(cd "$dir" && PATH="$dir/bin:$PATH" /bin/bash "$PROJECT_ROOT/src/skills/security-patterns/scripts/scan-vulnerabilities.sh" --fix 2>&1) || rc=$?
  if [[ "$rc" == 0 && "$(cat "$dir/calls")" == $'npm audit --json\npip-audit ' &&
        "$out" == *"run: npm audit fix"* && "$out" == *"run: pip-audit --fix"* ]]; then
    log_pass "scan-vulnerabilities.sh: --fix prints both patch commands and installs nothing"
  else
    log_fail "scan-vulnerabilities.sh --fix (rc=$rc): $(cat "$dir/calls" 2>/dev/null) ${out:0:300}"
  fi
}

# Monorepo mode: `portless list` failing at the subdomain-map capture must not
# abort the boot after the wrapper started (state file must still be written).
test_boot_monorepo_list_failure() {
  local proj="${TMP_BASE}/c3-proj"
  mkdir -p "${proj}"
  echo '{"name":"x"}' > "${proj}/package.json"
  echo '{}' > "${proj}/turbo.json"
  : > "${PIDS_FILE}"
  local out rc=0
  out=$(STUB_PORTLESS_MODE=list-fail STUB_PIDS="${PIDS_FILE}" \
        PATH="${STUB_DIR}:$PATH" CLAUDE_PROJECT_DIR="${proj}" \
        env -u CI -u GITHUB_ACTIONS bash "${BOOT_SH}" 2>&1) || rc=$?
  local sf="${proj}/.claude/state/dev-stack.json" mode=""
  [[ -f "${sf}" ]] && mode=$(jq -r '.mode // ""' "${sf}")
  kill_stub_pids
  if [[ "${rc}" == "0" && "${mode}" == "monorepo" ]]; then
    log_pass "boot.sh: monorepo boot survives a failing portless list"
  else
    log_fail "boot.sh monorepo list-fail (rc=${rc}, mode=${mode:-none}): ${out:0:300}"
  fi
}

# ── Run all tests ────────────────────────────────────────────────────────────

echo ""
echo "═══════════════════════════════════════════════════════════════"
echo "  Estate sweep T2: skill scripts under set -e"
echo "═══════════════════════════════════════════════════════════════"

require_tools

test_status_dead_pid_exits_zero
test_serve_alias_failure_no_leak
test_stop_alias_failure_continues

test_cleanup_untracked_blocks_without_confirm
test_cleanup_clean_removes
test_cleanup_dirty_confirmed_removes

test_boot_live_no_value_defaults
test_boot_live_explicit_value
test_boot_wait_failure 008 8 0
test_boot_wait_failure 0 120 1
test_boot_wait_failure 1.5 120 1
test_boot_wait_failure invalid 120 1
test_boot_curl_fallback 1 0
test_boot_curl_fallback never 1
test_wait_with_curl_http
test_scan_fix_runs_nothing
test_boot_monorepo_list_failure

echo ""
echo "═══════════════════════════════════════════════════════════════"
echo "  Summary: ${TESTS_PASSED} passed, ${TESTS_FAILED} failed"
echo "═══════════════════════════════════════════════════════════════"
if [[ "${TESTS_FAILED}" -gt 0 ]]; then
  echo "Failed tests:"
  for n in "${FAILED_NAMES[@]}"; do echo "  - ${n}"; done
  exit 1
fi
exit 0
