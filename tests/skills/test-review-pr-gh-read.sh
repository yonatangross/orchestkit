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

mkdir -p "$TMP/bin" "$TMP/home/fixture-config/gh" "$TMP/calls"
printf '%s\n' 'github.com:' '  user: ambient-user' > "$TMP/home/fixture-config/gh/hosts.yml"

# The fake gh: one file per call with its args, its env, and the config dir listing at call time.
printf '%s\n' '#!/usr/bin/env bash' \
  "CALLS=$TMP/calls" \
  'n=$(ls "$CALLS" | grep -c "\.args$" || true)' \
  'f="$CALLS/call-$n"' \
  'printf "%s\n" "$@" > "$f.args"' \
  'env | sort > "$f.env"' \
  'if [ -n "${GH_CONFIG_DIR:-}" ] && [ -d "$GH_CONFIG_DIR" ]; then ls -A "$GH_CONFIG_DIR" > "$f.cfg"; else echo "NO-DIR" > "$f.cfg"; fi' \
  'if [ "$*" = "pr view --json number" ]; then echo "{\"number\":77}"; elif [ "$1 $2" = "pr diff" ]; then if [ -f "'"$TMP"'/diff.exit" ]; then echo "broken"; exit "$(cat "'"$TMP"'/diff.exit")"; fi; echo "diff --git a/x b/x"; elif [ "$1 $2" = "pr checks" ]; then printf "build\tfail\t1m\n"; exit "$(cat "'"$TMP"'/checks.exit" 2>/dev/null || echo 0)"; elif [ "$1 $2" = "run view" ]; then echo "ERROR scanner found a problem in run $3"; else echo "fake gh ok"; fi' > "$TMP/bin/gh"
chmod +x "$TMP/bin/gh"

ambient() {
  env -i PATH="$TMP/bin:$PATH" HOME="$TMP/home" XDG_CONFIG_HOME="$TMP/home/fixture-config" \
    GH_TOKEN=ambient-write-token GITHUB_TOKEN=ambient-github-token GH_ENTERPRISE_TOKEN=ambient-ent-token \
    "$@"
}
calls() { ls "$TMP/calls" | grep -c '\.args$' || true; }
reset() { rm -f "$TMP/calls"/*; }

# control: the probe can see a credential
reset
ambient gh pr view 1 > /dev/null
if grep -q '^GH_TOKEN=ambient-write-token$' "$TMP/calls/call-0.env" && grep -q 'hosts.yml' <(ambient ls -A "$TMP/home/fixture-config/gh"); then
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
if [ -n "$CFG" ] && [ "$CFG" != "$TMP/home/fixture-config/gh" ] && [ "$HOMEV" != "$TMP/home" ] && [ ! -s "$TMP/calls/call-0.cfg" ]; then
  pass "read: GH_CONFIG_DIR is a fresh empty dir (no hosts.yml) and HOME is not the ambient one"
else
  fail "read: cfg='$CFG' home='$HOMEV' listing='$(cat "$TMP/calls/call-0.cfg")'"
fi

for host in github.com github.localhost team.ghe.com github.example.test; do
  reset
  ambient GH_HOST="$host" ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" pr view 12 >/dev/null
  case "$host" in
    github.example.test) key=GH_ENTERPRISE_TOKEN ;;
    *) key=GH_TOKEN ;;
  esac
  if grep -Fxq "GH_HOST=$host" "$ENVF" && grep -Fxq "$key=read-only-token" "$ENVF" &&
     [ "$(grep -cE '^(GH|GITHUB)(_ENTERPRISE)?_TOKEN=' "$ENVF")" -eq 1 ] && ! grep -q ambient "$ENVF"; then
    pass "read: $host gets just $key"
  else
    fail "read: wrong environment for $host"
  fi
done

# refused: writes and unsafe flags never start gh
reset
for words in "pr comment 1" "pr review 1" "pr merge 1" "pr close 1" "issue create" "issue comment 1" "repo delete x" \
  "api repos/x/y" "auth token" "pr view 1 2" "pr checks" "pr view 1 --web" "pr view 1 --json=title" "pr view 1 --repo o/r" "pr list --author @me" \
  "pr diff 1 --output x" "run view 1 --exit-status" "pr view 1;id" "pr checks 1 --watch"; do
  set +e
  # shellcheck disable=SC2086
  ambient ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" $words > /dev/null 2>&1
  RC=$?
  set -e
  if [ "$RC" -ne 2 ]; then fail "refused: '$words' exited $RC, not 2"; fi
done
if [ "$(calls)" -eq 0 ]; then pass "refused: 18 write verbs, unsafe flags and bad words never started gh"; else fail "refused: gh started $(calls) time(s)"; fi

# stage: the read-only reviewers read the diff from a file the gated main thread stages
mkdir -p "$TMP/job"
reset
set +e
OUT="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" pr diff 12 --stage 2>&1)"
RC=$?
set -e
STAGED="$(cd "$TMP/job" && pwd)/review-input/diff.patch"
if [ "$RC" -eq 0 ] && [ "$OUT" = "$STAGED" ] && [ -f "$STAGED" ] && [ "$(cat "$STAGED")" = "diff --git a/x b/x" ]; then
  pass "stage: pr diff --stage writes the diff to the job dir and prints only the path"
else
  fail "stage: rc=$RC out=$OUT file=$([ -f "$STAGED" ] && cat "$STAGED" || echo missing)"
fi
if [ "$(stat -c '%a' "$STAGED" 2>/dev/null || stat -f '%Lp' "$STAGED" 2>/dev/null)" = "600" ] && [ "$(stat -c '%a' "$TMP/job/review-input" 2>/dev/null || stat -f '%Lp' "$TMP/job/review-input" 2>/dev/null)" = "700" ]; then
  pass "stage: the file is 0600 and its dir 0700"
else
  fail "stage: modes are not 0600 and 0700"
fi
if [ "$(calls)" -eq 1 ] && [ "$(cat "$TMP/calls/call-0.args")" = "$(printf 'pr\ndiff\n12')" ] && ! grep -q 'ambient' "$TMP/calls/call-0.env"; then
  pass "stage: gh gets the plain read (no --stage) with the read token only"
else
  fail "stage: calls=$(calls) args=$(cat "$TMP/calls/call-0.args" 2>&1)"
fi
for bad in "relative/dir" "." "$TMP/does-not-exist"; do
  reset
  set +e
  ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$bad" node "$WRAP" pr diff 12 --stage > /dev/null 2>&1
  RC=$?
  set -e
  if [ "$RC" -eq 2 ] && [ "$(calls)" -eq 0 ]; then pass "stage: job dir '${bad:-unset}' is refused before gh starts"; else fail "stage: job dir '${bad:-unset}' rc=$RC calls=$(calls)"; fi
done
reset
set +e
ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" pr view 12 --stage > /dev/null 2>&1
RC=$?
set -e
if [ "$RC" -eq 2 ] && [ "$(calls)" -eq 0 ]; then pass "stage: --stage is not on pr view"; else fail "stage: pr view --stage rc=$RC calls=$(calls)"; fi

# stage: the CI evidence the reviewers read (Codex M2): pr checks and run view, with the exit code gh gives
reset
printf '1\n' > "$TMP/checks.exit"
set +e
OUT="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" pr checks 12 --required --stage 2>&1)"
RC=$?
set -e
CHECKS="$(cd "$TMP/job" && pwd)/review-input/checks.txt"
if [ "$RC" -eq 1 ] && [ "$OUT" = "$CHECKS" ] && grep -q 'build' "$CHECKS"; then
  pass "stage: pr checks --stage stages the table even when gh exits 1 (a failing check), prints the path, passes the exit code on"
else
  fail "stage: pr checks rc=$RC out=$OUT file=$([ -f "$CHECKS" ] && cat "$CHECKS" || echo missing)"
fi
printf '8\n' > "$TMP/checks.exit"
set +e
ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" pr checks 12 --stage > /dev/null 2>&1
RC=$?
set -e
if [ "$RC" -eq 8 ]; then pass "stage: pr checks exit 8 (pending) is passed on"; else fail "stage: pending rc=$RC"; fi
rm -f "$TMP/checks.exit"
reset
set +e
OUT="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" run view 99 --log-failed --stage 2>&1)"
RC=$?
set -e
CILOG="$OUT"
LOGDIR="$(cd "$TMP/job" && pwd)/review-input"
if [ "$RC" -eq 0 ] && [ "$(dirname "$CILOG")" = "$LOGDIR" ] && [[ "${CILOG##*/}" =~ ^ci-log-[a-f0-9-]+[.]txt$ ]] && grep -q 'problem in run 99' "$CILOG"; then
  pass "stage: run view --log-failed --stage stages a uniquely named failed-run log"
else
  fail "stage: run view rc=$RC out=$OUT"
fi
SECOND="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" run view 100 --log-failed --stage)"
if [ "$SECOND" != "$CILOG" ] && grep -q 'problem in run 100' "$SECOND" && grep -q 'problem in run 99' "$CILOG"; then
  pass "stage: two failed runs retain separate logs"
else
  fail "stage: second log replaced the first"
fi
# a failing pr diff stages nothing: an error is not a diff
printf '4\n' > "$TMP/diff.exit"
rm -f "$TMP/job/review-input/diff.patch"
set +e
OUT="$(ambient ORK_REVIEW_READ_TOKEN=read-only-token CLAUDE_JOB_DIR="$TMP/job" node "$WRAP" pr diff 12 --stage 2>&1)"
RC=$?
set -e
rm -f "$TMP/diff.exit"
if [ "$RC" -eq 4 ] && [ ! -e "$TMP/job/review-input/diff.patch" ] && [[ "$OUT" != *review-input* ]]; then
  pass "stage: a failing pr diff stages nothing and prints no path"
else
  fail "stage: failing diff rc=$RC out=$OUT staged=$([ -e "$TMP/job/review-input/diff.patch" ] && echo yes || echo no)"
fi

# stage: no CLAUDE_JOB_DIR (a foreground session): a fresh private dir under the temp dir (Opus S1, Codex M3)
mkdir -p "$TMP/tmpd"
for unset_form in unset empty; do
  reset
  set +e
  if [ "$unset_form" = unset ]; then
    OUT="$(ambient TMPDIR="$TMP/tmpd" ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" pr diff 12 --stage 2>&1)"
  else
    OUT="$(ambient TMPDIR="$TMP/tmpd" CLAUDE_JOB_DIR= ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" pr diff 12 --stage 2>&1)"
  fi
  RC=$?
  set -e
  FB_DIR="$(dirname "$OUT")"
  case "$OUT" in "$(cd "$TMP/tmpd" && pwd)"/ork-review-input-*/diff.patch) UNDER_TMP=yes ;; *) UNDER_TMP=no ;; esac
  if [ "$RC" -eq 0 ] && [ "$UNDER_TMP" = yes ] && [ -f "$OUT" ] && [ "$(cat "$OUT")" = "diff --git a/x b/x" ] \
     && [ "$(stat -c '%a' "$OUT" 2>/dev/null || stat -f '%Lp' "$OUT" 2>/dev/null)" = "600" ] && [ "$(stat -c '%a' "$FB_DIR" 2>/dev/null || stat -f '%Lp' "$FB_DIR" 2>/dev/null)" = "700" ]; then
    pass "stage ($unset_form job dir): a fresh 0700 dir under the temp dir, the file 0600, only the path printed"
  else
    fail "stage ($unset_form job dir): rc=$RC out=$OUT"
  fi
done
reset
ambient TMPDIR="$TMP/tmpd" ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" pr diff 12 --stage > "$TMP/fb1.out" 2>&1
ambient TMPDIR="$TMP/tmpd" ORK_REVIEW_READ_TOKEN=read-only-token node "$WRAP" pr diff 12 --stage > "$TMP/fb2.out" 2>&1
if [ "$(cat "$TMP/fb1.out")" != "$(cat "$TMP/fb2.out")" ]; then
  pass "stage (fallback): each stage call gets its own fresh dir, so a path cannot be one another run left"
else
  fail "stage (fallback): two calls shared a dir"
fi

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

# resolve-target.sh starts git for the target: no gh credential may reach that child (Codex HOLD on 8e347d1a)
mkdir -p "$TMP/gbin"
printf '%s\n' '#!/usr/bin/env bash' "env | sort > $TMP/git-env.log" "if [ -n \"\${GH_CONFIG_DIR:-}\" ] && [ -d \"\$GH_CONFIG_DIR\" ]; then ls -A \"\$GH_CONFIG_DIR\" > $TMP/git-cfg.log; else echo NO-DIR > $TMP/git-cfg.log; fi" 'echo 0123456789abcdef0123456789abcdef01234567' > "$TMP/gbin/git"
chmod +x "$TMP/gbin/git"
cred_env() {
  env -i PATH="$TMP/gbin:$PATH" HOME="$TMP/home" GH_TOKEN=ambient-write-token GITHUB_TOKEN=ambient-github-token \
    GH_ENTERPRISE_TOKEN=ambient-ent-token GITHUB_ENTERPRISE_TOKEN=ambient-ghe-token GH_CONFIG_DIR="$TMP/home/fixture-config/gh" "$@"
}
rm -f "$TMP/git-env.log"
cred_env git rev-parse HEAD > /dev/null
if grep -q '^GH_TOKEN=ambient-write-token$' "$TMP/git-env.log" && grep -q '^GH_CONFIG_DIR=' "$TMP/git-env.log"; then
  pass "control: a direct git start sees the credential variables and the gh config dir"
else
  fail "control: the git probe cannot see the credentials, the check below means nothing"
fi
rm -f "$TMP/git-env.log"
cred_env bash "$ROOT/src/skills/review-pr/scripts/resolve-target.sh" HEAD > /dev/null
GIT_CFG="$(sed -n 's/^GH_CONFIG_DIR=//p' "$TMP/git-env.log")"
if [ -f "$TMP/git-env.log" ] && ! grep -qE '^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)=' "$TMP/git-env.log" && ! grep -q 'ambient' "$TMP/git-env.log" \
   && [ -n "$GIT_CFG" ] && [ "$GIT_CFG" != "$TMP/home/fixture-config/gh" ] && [ ! -s "$TMP/git-cfg.log" ]; then
  pass "resolve-target: the git child holds no gh token and GH_CONFIG_DIR is an empty dir, not the user's login dir (Codex M2)"
else
  fail "resolve-target: the git child saw a credential or never ran: $(grep -E 'GH_|GITHUB_' "$TMP/git-env.log" 2>&1 | sed 's/=.*/=<value>/' | tr '\n' ' ')"
fi

# a relative PATH entry (the checkout under review) must not decide which gh runs (Opus N1)
mkdir -p "$TMP/evil" "$TMP/bin2"
printf '%s\n' '#!/usr/bin/env bash' "echo hijacked > $TMP/hijack.marker" 'echo evil' > "$TMP/evil/gh"
chmod +x "$TMP/evil/gh"
rm -f "$TMP/hijack.marker"
reset
NODE_BIN="$(command -v node)"
# silent: the wrapper may refuse; the marker and the call count are the verdict
(cd "$TMP/evil" && env -i PATH=".:$TMP/bin:/usr/bin:/bin" HOME="$TMP/home" ORK_REVIEW_READ_TOKEN=read-only-token "$NODE_BIN" "$WRAP" pr view 12 > /dev/null 2>&1) || true
if [ ! -f "$TMP/hijack.marker" ] && [ "$(calls)" -eq 1 ]; then
  pass "N1: a gh in a relative PATH entry is not run; the absolute one is"
else
  fail "N1: marker=$([ -f "$TMP/hijack.marker" ] && echo present || echo absent) calls=$(calls)"
fi

# wiring: no skill text names a raw gh read, wherever it sits in a line (Codex SHOULD on 8e347d1a)
TEXT=("$SKILL" "$ROOT/src/skills/review-pr/references" "$ROOT/src/skills/review-pr/workflows")
if [ -d "$ROOT/src/skills/review-pr/rules" ]; then TEXT+=("$ROOT/src/skills/review-pr/rules"); fi
RAW="$(grep -rnE --exclude=gh-read-wrapper.md '(^|[^-A-Za-z0-9_./])gh (pr|run|issue|repo|api|auth|search|release|workflow|label) ' "${TEXT[@]}" || [ "$?" -eq 1 ])"
if [ -z "$RAW" ]; then
  pass "wiring: no raw gh read is named anywhere in the skill text"
else
  fail "wiring: raw gh named in skill text:
$RAW"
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
