#!/usr/bin/env bash
# Test: /ork:review-pr runs with NO gh write credential by default (#4677).
#
# A fake gh records the environment it is started with. The wrapper is run under
# an ambient environment that holds every credential gh could find: GH_TOKEN,
# GITHUB_TOKEN, GH_ENTERPRISE_TOKEN and a logged-in config dir with hosts.yml.
#
#   control   the fake gh started directly under that environment SEES the
#             credential. Without this, "no credential seen" could just mean
#             the probe cannot see one.
#   default   through gh-read.mjs with no read token: refused, gh never starts
#   read      with a read token: gh starts once, GH_TOKEN is the read token and
#             nothing else, GH_CONFIG_DIR is an empty fresh dir (no hosts.yml at
#             call time), HOME is not the ambient one
#   refused   write verbs and unsafe flags: gh never starts
#   wiring    SKILL.md routes its gh reads through gh-read.mjs (no bare gh line),
#             so the wrapper is reached, not only present

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WRAP="$ROOT/src/skills/review-pr/scripts/gh-read.mjs"
SKILL="$ROOT/src/skills/review-pr/SKILL.md"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-gh-read.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

FAILED=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=$((FAILED + 1)); }

[ -f "$WRAP" ] || { echo "FAIL: $WRAP missing"; exit 1; }

mkdir -p "$TMP/bin" "$TMP/home/.config/gh" "$TMP/calls"
printf '%s\n' 'github.com:' '  user: ambient-user' > "$TMP/home/.config/gh/hosts.yml"

# The fake gh: one file per call with its args, its env, and the config dir listing at call time.
printf '%s\n' '#!/usr/bin/env bash' \
  "CALLS=$TMP/calls" \
  'n=$(ls "$CALLS" | grep -c "\.args$" || true)' \
  'f="$CALLS/call-$n"' \
  'printf "%s\n" "$@" > "$f.args"' \
  'env | sort > "$f.env"' \
  'if [ -n "${GH_CONFIG_DIR:-}" ] && [ -d "$GH_CONFIG_DIR" ]; then ls -A "$GH_CONFIG_DIR" > "$f.cfg"; else echo "NO-DIR" > "$f.cfg"; fi' \
  'if [ "$*" = "pr view --json number" ]; then echo "{\"number\":77}"; else echo "fake gh ok"; fi' > "$TMP/bin/gh"
chmod +x "$TMP/bin/gh"

ambient() {
  env -i PATH="$TMP/bin:$PATH" HOME="$TMP/home" XDG_CONFIG_HOME="$TMP/home/.config" \
    GH_TOKEN=ambient-write-token GITHUB_TOKEN=ambient-github-token GH_ENTERPRISE_TOKEN=ambient-ent-token \
    "$@"
}
calls() { ls "$TMP/calls" | grep -c '\.args$' || true; }
reset() { rm -f "$TMP/calls"/*; }

# control: the probe can see a credential
reset
ambient gh pr view 1 > /dev/null
if grep -q '^GH_TOKEN=ambient-write-token$' "$TMP/calls/call-0.env" && grep -q 'hosts.yml' <(ambient ls -A "$TMP/home/.config/gh"); then
  pass "control: a direct gh start sees GH_TOKEN and a logged-in config dir"
else
  fail "control: the probe cannot see the ambient credential, the rest of this test means nothing"
fi

# default: no read token, refused before gh starts
reset
set +e
OUT="$(ambient node "$WRAP" pr view 12 2>&1)"
RC=$?
set -e
if [ "$RC" -eq 2 ] && [ "$(calls)" -eq 0 ] && [[ "$OUT" == *"no read-only token"* ]]; then
  pass "default: no read token is refused and gh never starts"
else
  fail "default: rc=$RC calls=$(calls) out=$OUT"
fi

# read: with a read token the credential gh gets is that token alone
reset
ambient ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" pr view 12 --json title,body > /dev/null
ENVF="$TMP/calls/call-0.env"
[ -f "$ENVF" ] || fail "read: the fake gh recorded nothing, every check below would be vacuous"
if [ "$(calls)" -eq 1 ] && [ "$(cat "$TMP/calls/call-0.args")" = "$(printf 'pr\nview\n12\n--json\ntitle,body')" ]; then
  pass "read: gh started once with exactly the typed words"
else
  fail "read: calls=$(calls) args=$(cat "$TMP/calls/call-0.args" 2>&1)"
fi
if grep -q '^GH_TOKEN=read-only-token$' "$ENVF" && ! grep -q 'ambient' "$ENVF"; then
  pass "read: GH_TOKEN is the read token and no ambient credential value reaches gh"
else
  fail "read: env leaked or lost the token: $(grep -E 'TOKEN|ambient' "$ENVF" | sed 's/=.*/=<value>/')"
fi
if [ -f "$ENVF" ] && ! grep -q '^GITHUB_TOKEN=' "$ENVF" && ! grep -q '^GH_ENTERPRISE_TOKEN=' "$ENVF" && ! grep -q '^XDG_CONFIG_HOME=' "$ENVF"; then
  pass "read: GITHUB_TOKEN, GH_ENTERPRISE_TOKEN and XDG_CONFIG_HOME are not passed"
else
  fail "read: a credential variable reached gh"
fi
CFG="$(sed -n 's/^GH_CONFIG_DIR=//p' "$ENVF")"
HOMEV="$(sed -n 's/^HOME=//p' "$ENVF")"
if [ -n "$CFG" ] && [ "$CFG" != "$TMP/home/.config/gh" ] && [ "$HOMEV" != "$TMP/home" ] && [ ! -s "$TMP/calls/call-0.cfg" ]; then
  pass "read: GH_CONFIG_DIR is a fresh empty dir (no hosts.yml) and HOME is not the ambient one"
else
  fail "read: cfg='$CFG' home='$HOMEV' listing='$(cat "$TMP/calls/call-0.cfg")'"
fi

# refused: writes and unsafe flags never start gh
reset
for words in "pr comment 1" "pr review 1" "pr merge 1" "pr close 1" "issue create" "issue comment 1" "repo delete x" \
  "api repos/x/y" "auth token" "pr view 1 2" "pr checks" "pr view 1 --web" "pr view 1 --json=title" "pr view 1 --repo o/r" \
  "pr diff 1 --output x" "run view 1 --exit-status" "pr view 1;id" "pr checks 1 --watch"; do
  set +e
  # shellcheck disable=SC2086
  ambient ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" $words > /dev/null 2>&1
  RC=$?
  set -e
  if [ "$RC" -ne 2 ]; then fail "refused: '$words' exited $RC, not 2"; fi
done
if [ "$(calls)" -eq 0 ]; then pass "refused: 18 write verbs, unsafe flags and bad words never started gh"; else fail "refused: gh started $(calls) time(s)"; fi

# resolve-target.sh: the current-branch lookup is a gh read too
RT="$ROOT/src/skills/review-pr/scripts/resolve-target.sh"
reset
set +e
RT_OFF="$(ambient bash "$RT" 2>&1)"
set -e
if [ "$(calls)" -eq 0 ] && [[ "$RT_OFF" != *77* ]]; then
  pass "resolve-target: without a read token gh is never started and the PR is asked for"
else
  fail "resolve-target: calls=$(calls) out=$RT_OFF"
fi
reset
set +e
RT_ON="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token bash "$RT" 2>&1)"
set -e
if [ "$(calls)" -eq 1 ] && [[ "$RT_ON" == *77* ]] && ! grep -q 'ambient' "$TMP/calls/call-0.env" && grep -q '^GH_TOKEN=read-only-token$' "$TMP/calls/call-0.env"; then
  pass "resolve-target: the current-branch lookup runs through gh-read.mjs with the read token only"
else
  fail "resolve-target: calls=$(calls) out=$RT_ON"
fi

# wiring: the skill's default reads go through the wrapper
BARE="$(grep -cE '^[[:space:]]*gh[[:space:]]+(pr|run|issue|repo)[[:space:]]' "$SKILL" || true)"
VIA="$(grep -c 'gh-read\.mjs' "$SKILL" || true)"
if [ "$BARE" -eq 0 ] && [ "$VIA" -ge 3 ]; then
  pass "wiring: SKILL.md has no bare gh read line and names gh-read.mjs $VIA times"
else
  fail "wiring: $BARE bare gh read line(s) in SKILL.md, gh-read.mjs named $VIA time(s)"
fi

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED failure(s)"
  exit 1
fi
echo "all passed"
