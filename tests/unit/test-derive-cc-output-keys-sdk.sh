#!/usr/bin/env bash
# derive-cc-output-keys.mjs, SDK evidence source (the default since CC 2.1.351
# ships its CLI as Bun bytecode). Paired probes: each fault arm runs against a
# fixture with the fault present (must exit non-zero, with the named code) and
# the control fixture without it (must exit 0). Fixtures are synthetic and
# committed under tests/fixtures/cc-probe-sdk/; no network, no CC binary.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$REPO_ROOT/tests/fixtures/cc-probe-sdk"

FIX="$(mktemp -d "${TMPDIR:-/tmp}/ork-cc-sdk-probe.XXXXXX")"
cleanup() { rm -rf "$FIX"; }
trap cleanup EXIT

CHECK_FLAG="-""-check"
NODE_DIR="$(dirname "$(command -v node)")"

pass=0
fail=0
ok() { echo "  PASS: $1"; pass=$((pass + 1)); }
bad() { echo "  FAIL: $1"; fail=$((fail + 1)); }

# A private tree: the script, its lib, the synthetic module and spec.
make_tree() {
  local tree="$1"
  mkdir -p "$tree/scripts/lib" "$tree/src/hooks/bin" "$tree/spec"
  cp "$REPO_ROOT/scripts/derive-cc-output-keys.mjs" "$tree/scripts/"
  cp "$REPO_ROOT/scripts/lib/"*.mjs "$tree/scripts/lib/"
  cp "$FIXTURES/generated.mjs" "$tree/src/hooks/bin/cc-output-keys.generated.mjs"
  cp "$FIXTURES/spec.yml" "$tree/spec/cc-output-keys.spec.yml"
}

# A copy of one SDK fixture dir, editable per arm.
make_sdk() {
  local name="$1" dest="$2"
  mkdir -p "$dest"
  cp "$FIXTURES/$name/package.json" "$FIXTURES/$name/sdk.d.ts" "$dest/"
}

# Replace one exact string in a file; fail the test loudly when it is absent,
# so a fixture edit can never silently become a no-op arm.
replace_in() {
  local file="$1" from="$2" to="$3"
  node -e '
    const fs = require("fs");
    const [file, from, to] = process.argv.slice(1);
    const s = fs.readFileSync(file, "utf8");
    if (!s.includes(from)) { console.error("fixture edit missed: " + from); process.exit(9); }
    fs.writeFileSync(file, s.replace(from, to));
  ' "$file" "$from" "$to"
}

# run <tree> <sdk dir> <cli version> <out>; PATH and HOME carry no CC binary.
run() {
  local tree="$1" sdk="$2" cli="$3" out="$4"
  ( cd "$tree" && HOME="$FIX/home" PATH="/usr/bin:/bin:$NODE_DIR" \
      CC_OUTPUT_KEYS_SDK_DIR="$sdk" CC_OUTPUT_KEYS_CLI_VERSION="$cli" \
      node scripts/derive-cc-output-keys.mjs "$CHECK_FLAG" >"$out" 2>&1 )
}

expect() {
  local label="$1" want="$2" out="$3" pattern="${4:-}"
  local rc="$5"
  if [[ "$rc" -eq "$want" ]] && { [[ -z "$pattern" ]] || grep -qE "$pattern" "$out"; }; then
    ok "$label (exit $rc)"
  else
    bad "$label: exit $rc, want $want${pattern:+ and /$pattern/}"
    sed 's/^/      /' "$out"
  fi
}

mkdir -p "$FIX/home"
TREE="$FIX/tree"
make_tree "$TREE"
CLEAN="$FIX/sdk-clean"
make_sdk sdk-clean "$CLEAN"

echo "derive-cc-output-keys.mjs, SDK source"

# ── Control ────────────────────────────────────────────────────────────────
rc=0; run "$TREE" "$CLEAN" 2.1.900 "$FIX/control.out" || rc=$?
expect "control: declarations match the module" 0 "$FIX/control.out" '^OK: ' "$rc"
if grep -q 'PostCompact' "$FIX/control.out"; then
  ok "control: PostCompact reported as a reviewed exception, not silently passed"
else
  bad "control: PostCompact missing from the output"
fi

if grep -q '^UNTRACKED KEYS (informational' "$FIX/control.out" && grep -qx '  classifierContext: PostToolUse' "$FIX/control.out"; then
  ok "control: a declared key KEY_EVENTS does not track is printed, not judged"
else
  bad "control: untracked declared key not printed"; sed 's/^/      /' "$FIX/control.out"
fi

# ── Fault arms (each pairs with the control above) ─────────────────────────
arm() {
  local label="$1" want="$2" pattern="$3" from="$4" to="$5"
  local sdk="$FIX/sdk-$RANDOM"
  make_sdk sdk-clean "$sdk"
  replace_in "$sdk/sdk.d.ts" "$from" "$to"
  local rc=0
  run "$TREE" "$sdk" 2.1.900 "$sdk.out" || rc=$?
  expect "$label" "$want" "$sdk.out" "$pattern" "$rc"
}

arm "SDK declares additionalContext on an event the set lacks: DRIFT" 1 \
  'DRIFT \[EVENTS_WITH_ADDITIONAL_CONTEXT' \
  "    hookEventName: 'PermissionRequest';" \
  "    hookEventName: 'PermissionRequest';
    additionalContext?: string;"

arm "SDK union gains an event the set lacks: DRIFT" 1 \
  'DRIFT \[EVENTS_WITH_HOOK_EVENT_NAME' \
  "| PreSkillShellCommandHookSpecificOutput;" \
  "| PreSkillShellCommandHookSpecificOutput | WorktreeCreateHookSpecificOutput;
};
export declare type WorktreeCreateHookSpecificOutput = {
    hookEventName: 'WorktreeCreate';"

arm "SDK declares a tracked key on a new event: KEY_EVENTS DRIFT" 1 \
  'DRIFT \[KEY_EVENTS / key=permissionDecision\]' \
  "    hookEventName: 'Stop';" \
  "    hookEventName: 'Stop';
    permissionDecision?: HookPermissionDecision;"

arm "SDK drops a tracked key/event pair: KEY_EVENTS UNREVIEWED" 3 \
  'UNREVIEWED \[KEY_EVENTS / key=updatedToolOutput\]' \
  "    classifierContext?: string;
    updatedToolOutput?: unknown;" \
  "    classifierContext?: string;"

arm "SDK drops additionalContext from a schema-accepted event: UNREVIEWED" 3 \
  'ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED\]: no output-schema' \
  "    hookEventName: 'Notification';
    additionalContext?: string;" \
  "    hookEventName: 'Notification';"

arm "SDK drops additionalContext from a plain event: UNREVIEWED" 3 \
  'generated set has these events, SDK' \
  "    hookEventName: 'Stop';
    additionalContext?: string;" \
  "    hookEventName: 'Stop';"

arm "a tracked key only in a nested object is not a direct field" 3 \
  'UNREVIEWED \[KEY_EVENTS / key=decision\]' \
  "    decision: {
        behavior: 'allow';" \
  "    nested: {
        decision: 'allow';"

arm "a new untracked field passes and is printed" 0 '^  somethingNew: PostToolUse$' \
  "    classifierContext?: string;" \
  "    classifierContext?: string;
    somethingNew?: string;"

arm "union member with no declaration: CANNOT-OBSERVE" 2 \
  'has no object type declaration' \
  "| StopHookSpecificOutput |" "| StopHookSpecificOutputX |"

arm "inline union member: CANNOT-OBSERVE" 2 'not a named type' \
  "| StopHookSpecificOutput |" "| { hookEventName: 'Stop'; } |"

arm "envelope without hookSpecificOutput: CANNOT-OBSERVE" 2 \
  'declares no hookSpecificOutput field' \
  "    hookSpecificOutput?:" "    hookOutputRenamed?:"

arm "member without a hookEventName literal: CANNOT-OBSERVE" 2 \
  "declares no hookEventName: '<Event>' literal" \
  "    hookEventName: 'Stop';" "    hookEventName: string;"

# ── Codex HOLD on 8a5a34c8 ─────────────────────────────────────────────────
# 2 (Must): a field reached only through an intersection must not be lost;
# an unsupported declaration suffix is CANNOT-OBSERVE, never a partial read.
arm "intersection suffix on a variant: CANNOT-OBSERVE" 2 'unsupported declaration' \
  "    hookEventName: 'Stop';
    additionalContext?: string;
};" \
  "    hookEventName: 'Stop';
} & {
    additionalContext?: string;
};"

# 3 (Must): an unreadable declaration or package file is CANNOT-OBSERVE (2),
# never an uncaught exception (exit 1, which the workflow labels DRIFT).
for victim in sdk.d.ts package.json; do
  sdk="$FIX/sdk-unreadable-${victim%%.*}"
  make_sdk sdk-clean "$sdk"
  rm "$sdk/$victim"; mkdir "$sdk/$victim"
  rc=0; run "$TREE" "$sdk" 2.1.900 "$sdk.out" || rc=$?
  expect "$victim is a directory: CANNOT-OBSERVE" 2 "$sdk.out" 'CANNOT OBSERVE' "$rc"
done

# 6 (Should): the tarball is fetched from one explicit public URL.
url=$(node --input-type=module -e '
  const m = await import(process.argv[1]);
  console.log(typeof m.sdkTarballUrl === "function" ? m.sdkTarballUrl("0.3.900") : "missing");
' "$REPO_ROOT/scripts/lib/cc-sdk-hook-output.mjs")
if [[ "$url" == "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.900.tgz" ]]; then
  ok "tarball URL is the exact public registry path"
else
  bad "tarball URL: $url"
fi

# ── The module side of the same arbitration ────────────────────────────────
TREE2="$FIX/tree-no-exception"
make_tree "$TREE2"
replace_in "$TREE2/src/hooks/bin/cc-output-keys.generated.mjs" \
  "export const HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS = new Set(['PostCompact']);" \
  "export const HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS = new Set([]);"
rc=0; run "$TREE2" "$CLEAN" 2.1.900 "$FIX/no-exception.out" || rc=$?
expect "module asserts PostCompact with the exception removed: UNREVIEWED" 3 \
  "$FIX/no-exception.out" 'DRIFT \[EVENTS_WITH_HOOK_EVENT_NAME.*SDK.*does not' "$rc"

# ── KEY_EVENTS_REVIEWED_EXCEPTIONS (#5877) ─────────────────────────────────
# Present (the control): updatedToolOutput on PostToolUseFailure is undeclared
# by the SDK and passes as reviewed. Removed: the same pair is UNREVIEWED.
if grep -q 'updatedToolOutput @ PostToolUseFailure' "$FIX/control.out"; then
  ok "control: updatedToolOutput @ PostToolUseFailure reported as a reviewed exception"
else
  bad "control: reviewed KEY_EVENTS pair not reported"; sed 's/^/      /' "$FIX/control.out"
fi
TREE4="$FIX/tree-no-key-exception"
make_tree "$TREE4"
replace_in "$TREE4/src/hooks/bin/cc-output-keys.generated.mjs" \
  "  ['updatedToolOutput', new Set(['PostToolUseFailure'])]," ""
rc=0; run "$TREE4" "$CLEAN" 2.1.900 "$FIX/no-key-exception.out" || rc=$?
expect "KEY_EVENTS exception removed: the pair is UNREVIEWED" 3 \
  "$FIX/no-key-exception.out" 'UNREVIEWED \[KEY_EVENTS / key=updatedToolOutput\]' "$rc"

# An exception pair KEY_EVENTS does not assert breaks the module's own rule.
TREE5="$FIX/tree-orphan-exception"
make_tree "$TREE5"
replace_in "$TREE5/src/hooks/bin/cc-output-keys.generated.mjs" \
  "  ['updatedToolOutput', new Set(['PostToolUseFailure'])],
]);" "  ['updatedToolOutput', new Set(['PostToolUseFailure'])],
  ['retry', new Set(['PermissionDenied'])],
]);"
rc=0; run "$TREE5" "$CLEAN" 2.1.900 "$FIX/orphan.out" || rc=$?
expect "exception pair not in KEY_EVENTS: UNREVIEWED" 3 \
  "$FIX/orphan.out" 'every exception must be in KEY_EVENTS' "$rc"

# Once the SDK declares a reviewed pair, it passes and is reported STALE.
arm "SDK now declares the reviewed pair: passes, reported STALE" 0 \
  'STALE \[KEY_EVENTS_REVIEWED_EXCEPTIONS\]' \
  "    hookEventName: 'PostToolUseFailure';
    additionalContext?: string;" \
  "    hookEventName: 'PostToolUseFailure';
    additionalContext?: string;
    updatedToolOutput?: unknown;"

# ── KEY_EVENTS_REVIEWED_EXCLUSIONS ─────────────────────────────────────────
# The other direction: the SDK declares updatedInput on PreSkillShellCommand
# and the module leaves it out on a live run. Listed (the control): reviewed.
if grep -q '^EXCLUDED on a live run' "$FIX/control.out" && grep -q 'updatedInput @ PreSkillShellCommand' "$FIX/control.out"; then
  ok "control: updatedInput @ PreSkillShellCommand reported as a reviewed exclusion"
else
  bad "control: reviewed exclusion not reported"; sed 's/^/      /' "$FIX/control.out"
fi

EXCLUSION="  ['updatedInput', new Set(['PreSkillShellCommand'])],"

# module_arm <label> <want> <pattern> <sdk dir> <from> <to>: edit the module.
module_arm() {
  local label="$1" want="$2" pattern="$3" sdk="$4" from="$5" to="$6"
  local tree
  tree="$(mktemp -d "$FIX/tree-exclusion.XXXXXX")"
  make_tree "$tree"
  replace_in "$tree/src/hooks/bin/cc-output-keys.generated.mjs" "$from" "$to"
  local rc=0
  run "$tree" "$sdk" 2.1.900 "$tree.out" || rc=$?
  expect "$label" "$want" "$tree.out" "$pattern" "$rc"
}

module_arm "exclusion removed: the SDK-only pair is DRIFT" 1 \
  'DRIFT \[KEY_EVENTS / key=updatedInput\]' "$CLEAN" "$EXCLUSION" ""

# Listed pairs only: same key on another event, another key on the same event.
arm "excluded key on an event the exclusion does not name: DRIFT" 1 \
  'DRIFT \[KEY_EVENTS / key=updatedInput\]' \
  "    hookEventName: 'Stop';" \
  "    hookEventName: 'Stop';
    updatedInput?: Record<string, unknown>;"
arm "another tracked key on the excluded event: DRIFT" 1 \
  'DRIFT \[KEY_EVENTS / key=updatedToolOutput\]' \
  "    hookEventName: 'PreSkillShellCommand';" \
  "    hookEventName: 'PreSkillShellCommand';
    updatedToolOutput?: unknown;"

arm "SDK no longer declares the excluded pair: passes, reported STALE" 0 \
  'STALE \[KEY_EVENTS_REVIEWED_EXCLUSIONS\]' \
  "    hookEventName: 'PreSkillShellCommand';
    permissionDecision?: HookPermissionDecision;
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;" \
  "    hookEventName: 'PreSkillShellCommand';
    permissionDecision?: HookPermissionDecision;
    permissionDecisionReason?: string;"

# An exclusion never hides a pair KEY_EVENTS lists, declared by the SDK or not.
module_arm "exclusion on a listed pair the SDK declares: UNREVIEWED" 3 \
  'UNREVIEWED \[KEY_EVENTS_REVIEWED_EXCLUSIONS\]' "$CLEAN" "$EXCLUSION" \
  "$EXCLUSION
  ['permissionDecision', new Set(['PreToolUse'])],"
NO_DECISION="$FIX/sdk-no-decision"
make_sdk sdk-clean "$NO_DECISION"
replace_in "$NO_DECISION/sdk.d.ts" "    hookEventName: 'PreToolUse';
    permissionDecision?: HookPermissionDecision;" "    hookEventName: 'PreToolUse';"
module_arm "exclusion on a listed pair the SDK dropped: the pair is still UNREVIEWED" 3 \
  'UNREVIEWED \[KEY_EVENTS / key=permissionDecision\]' "$NO_DECISION" "$EXCLUSION" \
  "$EXCLUSION
  ['permissionDecision', new Set(['PreToolUse'])],"

# ── Version lock and inputs ────────────────────────────────────────────────
rc=0; run "$TREE" "$CLEAN" 2.1.901 "$FIX/mismatch.out" || rc=$?
expect "SDK claudeCodeVersion differs from the CLI under test: CANNOT-OBSERVE" 2 \
  "$FIX/mismatch.out" 'declares claudeCodeVersion 2.1.900, the CLI under test is 2.1.901' "$rc"

rc=0; run "$TREE" "$FIX/no-such-sdk" 2.1.900 "$FIX/nosdk.out" || rc=$?
expect "SDK dir without the package files: CANNOT-OBSERVE" 2 "$FIX/nosdk.out" 'lacks package.json or sdk.d.ts' "$rc"

rc=0
( cd "$TREE" && HOME="$FIX/home" PATH="/usr/bin:/bin:$NODE_DIR" CC_OUTPUT_KEYS_SDK_DIR="$CLEAN" \
    node scripts/derive-cc-output-keys.mjs "$CHECK_FLAG" >"$FIX/noversion.out" 2>&1 ) || rc=$?
expect "no CLI version and no binary: CANNOT-OBSERVE" 2 "$FIX/noversion.out" 'no Claude Code version' "$rc"

rc=0
( cd "$TREE" && HOME="$FIX/home" PATH="/usr/bin:/bin:$NODE_DIR" CC_PROBE_SOURCE=guess \
    node scripts/derive-cc-output-keys.mjs "$CHECK_FLAG" >"$FIX/badsource.out" 2>&1 ) || rc=$?
expect "unknown evidence source: CANNOT-OBSERVE" 2 "$FIX/badsource.out" 'unknown evidence source' "$rc"

: > "$TREE2/spec/cc-output-keys.spec.yml"
cp "$FIXTURES/generated.mjs" "$TREE2/src/hooks/bin/cc-output-keys.generated.mjs"
rc=0; run "$TREE2" "$CLEAN" 2.1.900 "$FIX/emptyspec.out" || rc=$?
expect "empty spec: CANNOT-OBSERVE before any SDK read" 2 "$FIX/emptyspec.out" 'has no content' "$rc"

# ── Report mode compares too ───────────────────────────────────────────────
# Findings are printed and do not fail the run; missing evidence still does.
report() {
  local tree="$1" sdk="$2" out="$3"
  ( cd "$tree" && HOME="$FIX/home" PATH="/usr/bin:/bin:$NODE_DIR" \
      CC_OUTPUT_KEYS_SDK_DIR="$sdk" CC_OUTPUT_KEYS_CLI_VERSION=2.1.900 \
      node scripts/derive-cc-output-keys.mjs >"$out" 2>&1 )
}
rc=0; report "$TREE" "$CLEAN" "$FIX/report-clean.out" || rc=$?
expect "report mode on agreeing evidence: compared, OK" 0 "$FIX/report-clean.out" '^OK: ' "$rc"
DRIFTED="$FIX/sdk-report-drift"
make_sdk sdk-clean "$DRIFTED"
replace_in "$DRIFTED/sdk.d.ts" "    hookEventName: 'Stop';" "    hookEventName: 'Stop';
    permissionDecision?: string;"
rc=0; report "$TREE" "$DRIFTED" "$FIX/report-drift.out" || rc=$?
expect "report mode prints DRIFT and exits 0" 0 "$FIX/report-drift.out" '^DRIFT \[KEY_EVENTS / key=permissionDecision\]' "$rc"
if grep -q '^OK: ' "$FIX/report-drift.out"; then bad "report mode printed OK beside a DRIFT"; else ok "report mode prints no OK beside a DRIFT"; fi
EMPTY_SPEC="$FIX/tree-report-empty-spec"
make_tree "$EMPTY_SPEC"
: > "$EMPTY_SPEC/spec/cc-output-keys.spec.yml"
rc=0; report "$EMPTY_SPEC" "$CLEAN" "$FIX/report-spec.out" || rc=$?
expect "report mode with an empty spec: CANNOT-OBSERVE" 2 "$FIX/report-spec.out" 'has no content' "$rc"

# ── Comment handling is load-bearing ──────────────────────────────────────
# The fixture's envelope JSDoc holds an unbalanced brace, as the real file's
# prose holds braces and apostrophes. Without comment handling, the control must fail.
TREE3="$FIX/tree-no-strip"
make_tree "$TREE3"
replace_in "$TREE3/scripts/lib/cc-sdk-hook-output.mjs" \
  "if (ch === '/' && text[i + 1] === '*') {" "if (ch === '') {"
rc=0; run "$TREE3" "$CLEAN" 2.1.900 "$FIX/nostrip.out" || rc=$?
expect "parser without comment handling cannot read the control" 2 "$FIX/nostrip.out" 'CANNOT OBSERVE' "$rc"

echo ""
echo "derive-cc-output-keys SDK source: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
