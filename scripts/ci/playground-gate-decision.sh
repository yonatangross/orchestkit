#!/usr/bin/env bash
# Decide whether a PR playground is required.
#
# The workflow step in .github/workflows/ci.yml only runs this script.
# Tests call it with the changed paths on stdin so the decision cannot
# drift away from the copy the gate ships.
#
# Env:
#   HEAD_REF     head branch
#   PR_AUTHOR    PR author login
#   IS_FORK      true when the head repo is not this repo
#   PR_NUMBER    when set and stdin has no paths, read the changed files
#                from the paginated PR files API via gh
#   GITHUB_REPOSITORY  owner/repo for that API call (set by Actions;
#                gh resolves {owner}/{repo} from the checkout when unset)
#   GITHUB_OUTPUT  when set, append required=true|false for the workflow
#
# Stdout always includes:
#   required=true|false
#   message=<notice text>
#   ::notice::<notice text>
# Exit 0. A missing diff is required=true (fail closed), not a crash.

set -uo pipefail

HEAD_REF="${HEAD_REF:-}"
PR_AUTHOR="${PR_AUTHOR:-}"
IS_FORK="${IS_FORK:-}"
PR_NUMBER="${PR_NUMBER:-}"

finish() {
  local required="$1"
  local message="$2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'required=%s\n' "$required" >> "$GITHUB_OUTPUT"
  fi
  printf 'required=%s\n' "$required"
  printf 'message=%s\n' "$message"
  printf '::notice::%s\n' "$message"
  exit 0
}

# Lab page dirs are docs/<type><sep><slug>/ where sep is two hyphen
# characters. Built by concatenation so this file does not contain that
# character pair as a literal. Same encoding the workflow already uses
# when it turns a branch name into a docs directory.
hyphen=-
pair="${hyphen}${hyphen}"
# README.md and CHANGELOG.md are docs at any depth (#4926); the rest of
# the list stays anchored at the repo root.
# src/hooks/src/ and scripts/ are maintenance internals (decision D3): hook
# source and repo tooling have no page-shaped surface. Both are anchored at
# the root, so docs/site/scripts/ and plugins/*/scripts/ are not exempt.
# Skills, agents, manifests and docs/site app code still need a page.
INERT="^((.*/)?README\\.md|(.*/)?CHANGELOG\\.md|CONTRIBUTING\\.md|SECURITY\\.md|CODE_OF_CONDUCT\\.md|LICENSE|\\.github/.*|vercel\\.json|[^/]*\\.toml|docs/[^/]*${pair}[^/]*/.*|docs/playgrounds/.*|docs/audits/.*|\\.claude/rules/.*|docs/site/public/lab/.*|docs/site/lab-manifest/.*|docs/site/lib/generated/lab-data\\.ts|src/hooks/src/.*|scripts/.*|bun\\.lock|package-lock\\.json|src/hooks/(bun\\.lock|package-lock\\.json)|mods/[^/]+/(bun\\.lock|package-lock\\.json)|orchestkit-demos/(bun\\.lock|package-lock\\.json)|docs/site/(bun\\.lock|package-lock\\.json)|packages/hook-contract/examples/generic-client/(bun\\.lock|package-lock\\.json)|src/mcp-server/(bun\\.lock|package-lock\\.json))$"

# Same classifier as src/hooks/src/lib/git.ts (hasTests), which is the
# repo's existing test globs: **/*.test.*, **/*.spec.*, **/__tests__/**,
# tests/**, and test/**.
TEST_FILE_RE='^(tests?/.*|.*/__tests__/.*|__tests__/.*|.*/[^/]*\.(test|spec)\.[^/]*|[^/]*\.(test|spec)\.[^/]*)$'

# Bot PRs never carry a playground.
if [ "$PR_AUTHOR" = "dependabot[bot]" ] || [ "$PR_AUTHOR" = "release-please[bot]" ] || [ "$PR_AUTHOR" = "github-actions[bot]" ] || [ "$PR_AUTHOR" = "orchestkit-release-bot[bot]" ]; then
  finish false "Skipping playground check for bot PR ($PR_AUTHOR)"
fi

# Automated branches, kept as a cheap fast path.
# Here-string, not a pipe: grep -q must not SIGPIPE a producer (#603).
if grep -qE '^(dependabot/|release-please|renovate/|chore/cc-snapshot-|ci/)' <<< "$HEAD_REF"; then
  finish false "Skipping playground check for automated branch ($HEAD_REF)"
fi

# Fork PRs. The Lab artifact is something only a maintainer knows how to
# produce, so a cross-repository PR is exempt. A branch pushed to this
# repo is never cross-repository, so this cannot dodge our own work.
if [ "$IS_FORK" = "true" ]; then
  finish false "Skipping playground check for fork PR ($PR_AUTHOR); maintainer adds the playground at merge time"
fi

FILES=""
if [ ! -t 0 ]; then
  FILES=$(cat)
fi
if [ -z "$FILES" ] && [ -n "$PR_NUMBER" ]; then
  # The files API, not the PR diff: GitHub refuses a diff past 300 files
  # (HTTP 406), which made every large PR fail closed here (#4571, #4965).
  # The files API pages at 100 and lists up to 3000 files. A failed call
  # leaves FILES empty, which fails closed below; its stderr is surfaced
  # as a warning so the cause is in the log.
  repo="${GITHUB_REPOSITORY:-}"
  if [ -z "$repo" ]; then
    repo='{owner}/{repo}'
  fi
  paginate="${pair}paginate"
  jq_flag="${pair}jq"
  api_err="$(mktemp "${TMPDIR:-/tmp}/ork-gate-api.XXXXXX")"
  # One JSON line per changed-file record: [filename, previous_filename or ""].
  # A rename must be judged on BOTH paths: a move from a path that needs a
  # playground into an exempt one (a mod lockfile) would otherwise look like
  # an exempt edit. JSON keeps each name whole (a name with a tab or newline
  # cannot split into fragments), and the record count below stays one line
  # per record, so it still matches changed_files.
  if ! FILES=$(gh api "$paginate" "repos/${repo}/pulls/${PR_NUMBER}/files?per_page=100" "$jq_flag" '.[] | [.filename, (.previous_filename // "")] | @json' 2>"$api_err"); then
    printf '::warning::PR files API read failed: %s\n' "$(head -c 300 "$api_err" | tr '\n' ' ')"
    FILES=""
  fi
  # The files API stops at 3000 files even when paginated, and says
  # nothing when it does. A list cut at the cap can hide a user-facing
  # path, so a non-empty list counts only when it matches the PR's own
  # changed_files total. Unreadable total, total past 3000, or any
  # mismatch: fail closed.
  if [ -n "$FILES" ]; then
    total=""
    if ! total=$(gh api "repos/${repo}/pulls/${PR_NUMBER}" "$jq_flag" '.changed_files' 2>"$api_err"); then
      printf '::warning::PR changed_files read failed: %s\n' "$(head -c 300 "$api_err" | tr '\n' ' ')"
      rm -f "$api_err"
      finish true "Could not read the PR changed_files total; requiring a playground (fail-closed)."
    fi
    read_count=$(printf '%s\n' "$FILES" | awk 'NF { n++ } END { print n + 0 }')
    if ! [[ "$total" =~ ^[0-9]+$ ]] || [ "$total" -gt 3000 ] || [ "$read_count" -ne "$total" ]; then
      rm -f "$api_err"
      finish true "The PR files API listed ${read_count} of ${total} changed files (GitHub lists at most 3000); requiring a playground (fail-closed)."
    fi
  fi
  rm -f "$api_err"
  # Every path of every record is classified below (a rename is inert only
  # if both are). A name with a control character (tab, newline, ...) or a
  # record that does not parse as [string, string] fails closed, and so does
  # a missing jq: the paths are never split by shell text handling.
  if [ -n "$FILES" ]; then
    if ! command -v jq > /dev/null 2>&1; then
      finish true "jq is not available to read the changed file names; requiring a playground (fail-closed)."
    fi
    ctrl=$(printf '%s\n' "$FILES" | jq -rs 'all(.[]; type == "array" and length == 2 and all(.[]; type == "string")) and (any(.[][]; test("[\u0000-\u001f\u007f]")) | not)' 2> /dev/null) || ctrl=""
    if [ "$ctrl" != "true" ]; then
      finish true "A changed file name has a control character (tab, newline, ...) or could not be read; requiring a playground (fail-closed)."
    fi
    FILES=$(printf '%s\n' "$FILES" | jq -r '.[] | select(. != "")')
  fi
fi

# gh name-only output ends in a newline, and a here-string adds another.
# An empty line matches neither pattern, so a docs-only or test-only diff
# would be treated as mixed and a playground would be required.
# Drop blank lines before the match. awk reads the whole stream (no
# early exit), so this is not the grep -q SIGPIPE race (#603).
FILES=$(printf '%s\n' "$FILES" | awk 'NF { print }')

has_path=0
while IFS= read -r line || [ -n "$line" ]; do
  [ -n "$line" ] || continue
  has_path=1
  break
done <<< "$FILES"

if [ "$has_path" -eq 0 ]; then
  finish true "Could not read the PR diff; requiring a playground (fail-closed)."
fi

# Here-string, not a pipe into grep -q. grep -q early-exits and would
# SIGPIPE a producer; under pipefail that flips this test (#603).
if ! grep -qvE "$INERT" <<< "$FILES"; then
  finish false "Skipping playground check: every changed file is docs or config only"
fi

# #4301: a hand-written test fix on a normal branch was blocked because
# the only skip was the automated-branch prefix. Exempt the diff only
# when every changed path is a test file. A test file riding along with
# source still requires a playground.
if ! grep -qvE "$TEST_FILE_RE" <<< "$FILES"; then
  finish false "test-only diff, no playground required"
fi

# A combination of exempt paths remains exempt. Testing inert workflow
# changes does not create a user-facing surface. Any source or unknown
# path still fails this union and requires a playground.
if ! grep -qvE "($INERT)|($TEST_FILE_RE)" <<< "$FILES"; then
  finish false "Skipping playground check: every changed file is inert or a test"
fi

finish true "Playground required (PR touches user-facing paths)"
