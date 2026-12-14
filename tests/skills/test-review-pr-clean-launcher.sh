#!/usr/bin/env bash
# Test: the clean review launcher starts Claude Code with no gh credential (#4677).
#
# A fake claude records the environment it is started with. The launcher is run
# under an ambient environment that holds every credential the post gate refuses:
# the four token variables and a logged-in gh config dir.
#
#   control   the fake claude started directly sees them, so "none seen" below is
#             not a blind probe
#   clean     through the launcher: none of the four variables, GH_CONFIG_DIR at a
#             fresh empty dir, the read token present, HOME and the arguments kept,
#             the exit status passed on, the temp dir removed afterwards
#   token     from the environment, or from a configured ref read by a helper; none
#             or a failing helper means refuse (exit 2) and claude never starts;
#             the token is never printed and never on a command line
#   path      claude is found on absolute PATH entries only

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LAUNCH="$ROOT/src/skills/review-pr/scripts/review-clean.sh"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-clean-launch.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

FAILED=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=$((FAILED + 1)); }

[ -f "$LAUNCH" ] || { echo "FAIL: $LAUNCH missing"; exit 1; }
[ -x "$LAUNCH" ] || { echo "FAIL: $LAUNCH is not executable"; exit 1; }

mkdir -p "$TMP/bin" "$TMP/calls" "$TMP/home/fixture-config/gh"
printf '%s\n' 'github.com:' '  user: ambient-user' > "$TMP/home/fixture-config/gh/hosts.yml"

# The fake claude: one set of files per start; the calls dir is baked in because the launcher passes no test variables.
printf '%s\n' '#!/usr/bin/env bash' \
  "CALLS=$TMP/calls" \
  'n=$(ls "$CALLS" | grep -c "\.args$" || true)' \
  'printf "%s\n" "$@" > "$CALLS/call-$n.args"' \
  'env | sort > "$CALLS/call-$n.env"' \
  'if [ -n "${GH_CONFIG_DIR:-}" ] && [ -d "$GH_CONFIG_DIR" ]; then ls -A "$GH_CONFIG_DIR" > "$CALLS/call-$n.cfg"; else echo NO-DIR > "$CALLS/call-$n.cfg"; fi' \
  'exit "${FAKE_CLAUDE_EXIT:-0}"' > "$TMP/bin/claude"
chmod +x "$TMP/bin/claude"

# A fake op helper: prints a token only for the one ref it is given.
printf '%s\n' '#!/usr/bin/env bash' \
  'if [ "${1:-}" = "op://<vault>/<item>/credential" ]; then echo from-broker-token; else echo "no such ref" >&2; exit 1; fi' > "$TMP/bin/fake-op-read"
chmod +x "$TMP/bin/fake-op-read"
printf '%s\n' '#!/usr/bin/env bash' 'echo "denied" >&2' 'exit 1' > "$TMP/bin/failing-op-read"
chmod +x "$TMP/bin/failing-op-read"
printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$TMP/bin/empty-op-read"
chmod +x "$TMP/bin/empty-op-read"

ambient() {
  env -i PATH="$TMP/bin:/usr/bin:/bin" HOME="$TMP/home" XDG_CONFIG_HOME="$TMP/home/fixture-config" TERM=xterm \
    GH_TOKEN=ambient-write-token GITHUB_TOKEN=ambient-github-token \
    GH_ENTERPRISE_TOKEN=ambient-ent-token GITHUB_ENTERPRISE_TOKEN=ambient-ghe-token "$@"
}
calls() { ls "$TMP/calls" | grep -c '\.args$' || true; }
reset() { rm -f "$TMP/calls"/*; }
has() { case "$OUT" in *"$1"*) return 0 ;; esac; return 1; }

# control
reset
ambient claude --version > /dev/null
if grep -q '^GH_TOKEN=ambient-write-token$' "$TMP/calls/call-0.env" && grep -q '^GITHUB_ENTERPRISE_TOKEN=' "$TMP/calls/call-0.env" && [ -f "$TMP/home/fixture-config/gh/hosts.yml" ]; then
  pass "control: a direct claude start sees the token variables and a logged-in config dir"
else
  fail "control: the probe cannot see the credentials, the rest of this test means nothing"
fi

# clean: token from the environment
reset
set +e
OUT="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token FAKE_CLAUDE_EXIT=7 "$LAUNCH" --model sonnet --verbose 2>&1)"
RC=$?
set -e
ENVF="$TMP/calls/call-0.env"
if [ "$(calls)" -eq 1 ] && [ -f "$ENVF" ]; then pass "clean: claude started once"; else fail "clean: claude started $(calls) time(s)"; fi
if [ -f "$ENVF" ] && ! grep -qE '^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)=' "$ENVF" && ! grep -q 'ambient' "$ENVF"; then
  pass "clean: none of the four token variables and no ambient value reaches claude"
else
  fail "clean: a credential reached claude: $(grep -E 'TOKEN|ambient' "$ENVF" | sed 's/=.*/=<value>/' | tr '\n' ' ')"
fi
CFG="$(sed -n 's/^GH_CONFIG_DIR=//p' "$ENVF")"
if [ -n "$CFG" ] && [ "$CFG" != "$TMP/home/fixture-config/gh" ] && [ ! -s "$TMP/calls/call-0.cfg" ] && [ ! -e "$CFG/hosts.yml" ]; then
  pass "clean: GH_CONFIG_DIR is a fresh empty dir with no hosts.yml (the gate's own test for a login)"
else
  fail "clean: cfg='$CFG' listing='$(cat "$TMP/calls/call-0.cfg")'"
fi
if grep -q '^ORK_REVIEW_READ_TOKEN=read-only-token$' "$ENVF" && grep -q "^HOME=$TMP/home$" "$ENVF"; then
  pass "clean: the read token and HOME reach claude (HOME keeps the posting login reachable)"
else
  fail "clean: read token or HOME missing"
fi
if [ "$(cat "$TMP/calls/call-0.args")" = "$(printf '%s\n%s\n%s' --model sonnet --verbose)" ] && [ "$RC" -eq 7 ]; then
  pass "clean: arguments pass through and claude's exit status is the launcher's"
else
  fail "clean: args='$(cat "$TMP/calls/call-0.args")' rc=$RC"
fi
if [ -n "$CFG" ] && [ ! -e "$CFG" ]; then pass "clean: the temp config dir is removed after claude exits"; else fail "clean: $CFG still exists"; fi

# the poster binding: the dir the user had is recorded for post-review.mjs, never used by the session
reset
OUT="$(ambient GH_CONFIG_DIR=/example/home/custom-gh ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" 2>&1)"
CFG2="$(sed -n 's/^GH_CONFIG_DIR=//p' "$TMP/calls/call-0.env")"
if grep -q '^ORK_POST_GH_CONFIG_DIR=/example/home/custom-gh$' "$TMP/calls/call-0.env" && [ "$CFG2" != "/example/home/custom-gh" ] && [ -n "$CFG2" ]; then
  pass "poster: a custom login dir is recorded in ORK_POST_GH_CONFIG_DIR and the session gets an empty one"
else
  fail "poster: record=$(grep ORK_POST_GH_CONFIG_DIR "$TMP/calls/call-0.env" 2>&1) cfg=$CFG2"
fi
reset
OUT="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" 2>&1)"
if ! grep -q '^ORK_POST_GH_CONFIG_DIR=' "$TMP/calls/call-0.env"; then
  pass "poster: with no custom dir nothing is recorded (the login is at gh's default dir)"
else
  fail "poster: a record was made with no custom dir"
fi
reset
set +e
OUT="$(ambient GH_CONFIG_DIR=relative/gh ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" 2>&1)"
RC=$?
set -e
if [ "$RC" -eq 2 ] && [ "$(calls)" -eq 0 ] && has 'GH_CONFIG_DIR'; then
  pass "poster: a relative GH_CONFIG_DIR cannot be bound and is refused before claude starts"
else
  fail "poster: rc=$RC calls=$(calls) out=$OUT"
fi

# the same path rule at both ends (Codex SHOULD): what the poster would refuse, the launcher refuses before claude starts
for badcfg in "/example/home/work login" "/example/home/../x" "/example/home/a;b" "/example/home/\$HOME" "/"; do
  reset
  set +e
  OUT="$(ambient GH_CONFIG_DIR="$badcfg" ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" 2>&1)"
  RC=$?
  set -e
  if [ "$RC" -eq 2 ] && [ "$(calls)" -eq 0 ] && has 'GH_CONFIG_DIR'; then
    pass "poster path: '$badcfg' is refused by the launcher, claude never starts"
  else
    fail "poster path: '$badcfg' rc=$RC calls=$(calls) out=$OUT"
  fi
done
reset
OUT="$(ambient GH_CONFIG_DIR=/example/home/.config/gh-work ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" 2>&1)"
if [ "$(calls)" -eq 1 ] && grep -q '^ORK_POST_GH_CONFIG_DIR=/example/home/.config/gh-work$' "$TMP/calls/call-0.env"; then
  pass "poster path: a plain absolute dir with a dot and a dash is accepted and recorded"
else
  fail "poster path: plain dir rc calls=$(calls) out=$OUT"
fi

# token: from a configured ref through a helper
reset
OUT="$(ambient ORK_REVIEW_READ_TOKEN_REF="op://<vault>/<item>/credential" ORK_OP_READ="$TMP/bin/fake-op-read" "$LAUNCH" 2>&1)"
if [ "$(calls)" -eq 1 ] && grep -q '^ORK_REVIEW_READ_TOKEN=from-broker-token$' "$TMP/calls/call-0.env"; then
  pass "token: read through the configured helper and ref"
else
  fail "token: calls=$(calls) out=$OUT"
fi
if ! has 'from-broker-token' && ! grep -q 'from-broker-token' "$TMP/calls/call-0.args"; then
  pass "token: never printed by the launcher and never on claude's command line"
else
  fail "token: the value leaked: $OUT"
fi
if ! grep -q '^ORK_REVIEW_READ_TOKEN_REF=' "$TMP/calls/call-0.env" && ! grep -q '^ORK_OP_READ=' "$TMP/calls/call-0.env"; then
  pass "token: the ref and the helper path do not reach claude"
else
  fail "token: the ref or helper variable reached claude"
fi

# refuse: no token source, a failing helper, an empty helper, a wrong ref
for case_name in none failing empty wrongref; do
  reset
  case "$case_name" in
    none) set +e; OUT="$(ambient "$LAUNCH" 2>&1)"; RC=$? ;;
    failing) set +e; OUT="$(ambient ORK_REVIEW_READ_TOKEN_REF="op://<vault>/<item>/credential" ORK_OP_READ="$TMP/bin/failing-op-read" "$LAUNCH" 2>&1)"; RC=$? ;;
    empty) set +e; OUT="$(ambient ORK_REVIEW_READ_TOKEN_REF="op://<vault>/<item>/credential" ORK_OP_READ="$TMP/bin/empty-op-read" "$LAUNCH" 2>&1)"; RC=$? ;;
    wrongref) set +e; OUT="$(ambient ORK_REVIEW_READ_TOKEN_REF="op://<vault>/<other-item>/credential" ORK_OP_READ="$TMP/bin/fake-op-read" "$LAUNCH" 2>&1)"; RC=$? ;;
  esac
  set -e
  if [ "$RC" -eq 2 ] && [ "$(calls)" -eq 0 ] && has 'ORK_REVIEW_READ_TOKEN'; then
    pass "refuse ($case_name): exit 2, claude never starts, the message names ORK_REVIEW_READ_TOKEN"
  else
    fail "refuse ($case_name): rc=$RC calls=$(calls) out=$OUT"
  fi
done

# path: a relative PATH entry (the checkout) must not decide which claude runs
mkdir -p "$TMP/evil"
printf '%s\n' '#!/usr/bin/env bash' "echo hijacked > $TMP/hijack.marker" > "$TMP/evil/claude"
chmod +x "$TMP/evil/claude"
rm -f "$TMP/hijack.marker"
reset
# silent: the launcher may refuse; the marker and the call count are the verdict
(cd "$TMP/evil" && env -i PATH=".:$TMP/bin:/usr/bin:/bin" HOME="$TMP/home" ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" > /dev/null 2>&1) || true
if [ ! -f "$TMP/hijack.marker" ] && [ "$(calls)" -eq 1 ]; then
  pass "path: a claude in a relative PATH entry is not run; the absolute one is"
else
  fail "path: marker=$([ -f "$TMP/hijack.marker" ] && echo present || echo absent) calls=$(calls)"
fi

# no claude at all
reset
set +e
OUT="$(env -i PATH=/usr/bin:/bin HOME="$TMP/home" ORK_REVIEW_READ_TOKEN=read-only-token "$LAUNCH" 2>&1)"
RC=$?
set -e
if [ "$RC" -eq 2 ] && has 'claude'; then pass "path: no claude on an absolute PATH entry is refused"; else fail "path: rc=$RC out=$OUT"; fi

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED failure(s)"
  exit 1
fi
echo "all passed"
