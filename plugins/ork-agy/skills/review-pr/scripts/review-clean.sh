#!/usr/bin/env bash
# review-clean.sh: start Claude Code for /ork:review-pr with no gh credential (#4677).
#
#   bash <plugin root>/skills/review-pr/scripts/review-clean.sh [claude arguments]
#
# The post gate refuses a review in a session that holds a gh credential, because
# every reviewer the skill spawns would inherit it. This starts a session with none:
#   - GH_TOKEN, GITHUB_TOKEN, GH_ENTERPRISE_TOKEN and GITHUB_ENTERPRISE_TOKEN removed;
#   - GH_CONFIG_DIR at a fresh empty directory, so gh reads no login from its config
#     dir (removed again when claude exits). A login the keychain holds is NOT hidden by
#     this: that is why the reviewers have no shell, see references/gh-read-wrapper.md. HOME is kept, and the dir the user had (if GH_CONFIG_DIR was
#     set) is recorded in ORK_POST_GH_CONFIG_DIR, so post-review.mjs, the only process
#     that may post and only after --post, starts gh bound to exactly that login;
#   - ORK_REVIEW_READ_TOKEN set, the token gh-read.mjs reads with.
#
# The read token comes from, in order:
#   1. ORK_REVIEW_READ_TOKEN already in the environment;
#   2. ORK_REVIEW_READ_TOKEN_REF, an op:// reference, read by the helper named in
#      ORK_OP_READ (called as `helper REF`, it prints the token), or by `op read REF`
#      when ORK_OP_READ is unset and op is on PATH.
# No token, an unreadable ref or an empty answer is a refusal (exit 2): claude does
# not start. The token goes only into claude's environment, never onto a command
# line, never to a file, never to the terminal.
#
# The token to make: a fine-grained personal access token for this repository only,
# read-only Contents and Pull requests (Actions and Checks read as well for the CI
# reads), with an expiry (30 days or less) and a rotation date. It is made by the
# operator; nothing here creates it.
# claude is found on absolute PATH entries only: the checkout under review cannot
# decide which claude runs. Design: references/gh-read-wrapper.md.

set -euo pipefail

refuse() {
  printf 'review-clean: refused: %s\n' "$1" >&2
  exit 2
}

token="${ORK_REVIEW_READ_TOKEN:-}"
if [ -z "$token" ] && [ -n "${ORK_REVIEW_READ_TOKEN_REF:-}" ]; then
  ref="$ORK_REVIEW_READ_TOKEN_REF"
  case "$ref" in op://*) ;; *) refuse "ORK_REVIEW_READ_TOKEN_REF must be an op:// reference." ;; esac
  helper="${ORK_OP_READ:-}"
  if [ -n "$helper" ]; then
    if ! token="$("$helper" "$ref")"; then token=""; fi
  elif command -v op > /dev/null; then
    if ! token="$(op read "$ref")"; then token=""; fi
  fi
fi
if [ -z "$token" ]; then
  refuse "no read-only token. Set ORK_REVIEW_READ_TOKEN, or ORK_REVIEW_READ_TOKEN_REF (an op:// reference) with ORK_OP_READ naming a helper that prints it. The token is fine-grained, this repository only, read-only Contents and Pull requests, with an expiry."
fi

claude=""
IFS=':' read -r -a dirs <<< "$PATH"
for dir in "${dirs[@]}"; do
  case "$dir" in /*) ;; *) continue ;; esac
  if [ -f "$dir/claude" ] && [ -x "$dir/claude" ]; then
    claude="$dir/claude"
    break
  fi
done
[ -n "$claude" ] || refuse "claude was not found on an absolute PATH entry."

# The login dir the user had, recorded for the poster. The poster (post-review.mjs) accepts only an
# absolute plain path: letters, digits and _ . / - with no .. component. The same rule is applied here,
# so a dir the poster would refuse is refused before claude starts, not after a review.
post_cfg="${GH_CONFIG_DIR:-}"
if [ -n "$post_cfg" ]; then
  plain='^/[A-Za-z0-9_./-]+$'
  if ! [[ "$post_cfg" =~ $plain ]] || [[ "/$post_cfg/" == */../* ]]; then
    refuse "GH_CONFIG_DIR ($post_cfg) is not an absolute plain path (letters, digits and _ . / - only, no .. component), so the login the poster must use cannot be bound. Set it to such a path or unset it."
  fi
fi

cfg="$(mktemp -d "${TMPDIR:-/tmp}/ork-review-gh.XXXXXX")"
cleanup() { rm -rf "$cfg"; }
trap cleanup EXIT

# The assignments before env are environment, not arguments, so the token is not on
# any command line. env then drops what the review must not inherit, including the
# ref and helper names this script used.
status=0
if [ -n "$post_cfg" ]; then
  ORK_POST_GH_CONFIG_DIR="$post_cfg" GH_CONFIG_DIR="$cfg" ORK_REVIEW_READ_TOKEN="$token" /usr/bin/env \
    -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN \
    -u ORK_REVIEW_READ_TOKEN_REF -u ORK_OP_READ \
    "$claude" "$@" || status=$?
else
  GH_CONFIG_DIR="$cfg" ORK_REVIEW_READ_TOKEN="$token" /usr/bin/env \
    -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN \
    -u ORK_REVIEW_READ_TOKEN_REF -u ORK_OP_READ -u ORK_POST_GH_CONFIG_DIR \
    "$claude" "$@" || status=$?
fi
exit "$status"
