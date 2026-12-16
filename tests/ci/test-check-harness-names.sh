#!/usr/bin/env bash
set -euo pipefail

check="$(git rev-parse --show-toplevel)/scripts/ci/check-harness-names.py"
fixture="$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")"
trap 'rm -rf "$fixture"' EXIT
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
cd "$fixture"
git init -q
mkdir -p src plugins/ork scripts/ci tests/unit
printf 'clean\n' > src/example
touch plugins/ork/example
git add src plugins
python3 "$check"

printf 'fault3_rc send_to_user_suffix predelegate_task\n' >> src/example
printf '# T3 Code\n' > scripts/ci/version-skip-pattern.sh
printf '# T3 Code\n' > tests/unit/test-pre-push-hook.sh
git add scripts tests
printf 'send_to_user\n' > plugins/untracked
python3 "$check"

reject() {
  local file="$1" name="$2" output rc=0
  output="$(python3 "$check")" || rc=$?
  if [[ "$rc" != 1 || "$output" != "$file:2:$name" ]]; then
    printf 'Expected %s:2:%s and exit 1, got %s and exit %s\n' "$file" "$name" "$output" "$rc" >&2
    exit 1
  fi
  printf 'Rejected %s\n' "$output"
}

printf 'clean\ncall send_to_user here\n' > src/example
reject src/example send_to_user
: > src/example
printf 'clean\nmcp__t3-code__html_render\n' > plugins/ork/example
reject plugins/ork/example mcp__t3-code__html_render
printf 'clean\nT3 Code\n' > plugins/ork/example
reject plugins/ork/example 'T3 Code'
printf 'clean\ndelegate_task\n' > plugins/ork/example
reject plugins/ork/example delegate_task
: > plugins/ork/example
printf 'clean\nt3_example\n' > src/example
reject src/example t3_example
printf 'clean\nt3_thread2\n' > src/example
reject src/example t3_thread2
printf 'clean\nt3_Read\n' > src/example
reject src/example t3_Read
printf 'clean\nmcp__t3-code__Read2\n' > src/example
reject src/example mcp__t3-code__Read2

# The index still lists this file after a working tree deletion.
rm src/example
python3 "$check"
