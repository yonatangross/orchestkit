#!/usr/bin/env bash
# Exercise the actual scanner on tracked working files and isolated canaries.
set -euo pipefail
cd "$(dirname "$0")/../.."
# pwd -P: the scanner reports clean paths, TMPDIR on a Mac ends in a slash.
# Two steps: in Bash 3.2 `cd ""` succeeds, so a failed mktemp inside one line
# would leave the trap below pointing at the checkout.
tmp=$(mktemp -d "${TMPDIR:-/tmp}/ork-gitleaks.XXXXXX") || exit 1
tmp=$(cd "$tmp" && pwd -P)
trap 'rm -rf "$tmp"' EXIT

# The secret-scanning action installs its binary in a different job. Follow
# the OSV gate's verified temporary install pattern on the security runner.
scanner=$(command -v gitleaks || true)
if [[ -z "$scanner" || "${GITHUB_ACTIONS:-}" == true ]]; then
  version=8.24.3
  case "$(uname -sm)" in
    'Linux x86_64') platform=linux_x64; digest=9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c ;;
    *) echo 'Install gitleaks to run the secret scan' >&2; exit 2 ;;
  esac
  archive="gitleaks_${version}_${platform}.tar.gz"
  curl -fsSL --connect-timeout 15 --max-time 120 --retry 3 --retry-max-time 180 \
    "https://github.com/gitleaks/gitleaks/releases/download/v$version/$archive" -o "$tmp/$archive" || {
    echo "FAIL: gitleaks download ($archive)" >&2
    exit 2
  }
  (cd "$tmp" && printf '%s  %s\n' "$digest" "$archive" | sha256sum -c - && tar xzf "$archive" gitleaks)
  scanner="$tmp/gitleaks"
fi
"$scanner" version
scan() {
  "$scanner" dir --redact --config "$PWD/.gitleaks.toml" --exit-code 42 "$@"
}

# A distinct exit code keeps scanner errors from satisfying the assertion.
mkdir "$tmp/probes" "$tmp/current"
for path in src/app.ts src/skills/dev/SKILL.md docs/guide.md \
  src/__tests__/unit.ts src/app.test.ts src/app.spec.ts tests/security/test-example.sh \
  plugins/ork/skills/dev/SKILL.md skills/dev/SKILL.md docs/site/lib/indexnow.ts; do
  mkdir -p "$tmp/probes/$(dirname "$path")"
  printf 'gh%s_%s\n' p "$(openssl rand -hex 18)" > "$tmp/probes/$path"
done
rc=0
scan --report-path "$tmp/report.json" "$tmp/probes" || rc=$?
if [[ $rc != 42 ]]; then
  echo "Expected GitHub token findings, scanner exited $rc" >&2
  exit 1
fi
find "$tmp/probes" -type f | sort > "$tmp/expected"
jq -r '.[] | select(.RuleID == "github-pat") | .File' "$tmp/report.json" | sort -u > "$tmp/actual"
diff -u "$tmp/expected" "$tmp/actual"
echo 'PASS: source, skill, docs test paths and generated copies detected'

# Include local edits without scanning dependencies, caches or the probes.
git ls-files -z | tar -cf - --null -T - | tar -xf - -C "$tmp/current"
test -s "$tmp/current/.gitleaks.toml"
scan "$tmp/current"
echo 'PASS: tracked files clean'
