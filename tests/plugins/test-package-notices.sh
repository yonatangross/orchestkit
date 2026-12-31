#!/usr/bin/env bash
# Each directory can be installed without the rest of the repository.
set -euo pipefail
cd "$(dirname "$0")/../.."

errors=0
for dir in plugins/*/ mods/*/; do
    if ! cmp -s LICENSE "${dir}LICENSE"; then
        echo "${dir}LICENSE is missing or differs from the root LICENSE"
        errors=$((errors + 1))
    fi
    if ! grep -Fq 'https://github.com/yonatangross/orchestkit/blob/main/SECURITY.md' "${dir}SECURITY.md" 2>/dev/null; then
        echo "${dir}SECURITY.md is missing or lacks the policy link"
        errors=$((errors + 1))
    fi
done

echo "Package notice errors: $errors"
exit "$errors"
