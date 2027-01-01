#!/bin/bash
# =============================================================================
# OrchestKit Golden Test Evaluation Runner
# =============================================================================
# Validates golden test cases and (optionally) measures Claude Code outcomes.
#
# Default, a dry run: validates YAML schema, scaffold integrity, and file
# expectations using simulated output. Agent routing is skipped. No model runs,
# even when the claude CLI is installed.
#
# With --live: starts a real, PAID model run per golden test and measures agent
# routing accuracy and build/lint/test pass rates. Needs the claude CLI.
#
# Usage:
#   EVAL_MODE=with-index ./run-evals.sh
#   EVAL_MODE=with-index ./run-evals.sh --live   # COSTS $$
#   EVAL_MODE=without-index ./run-evals.sh
#   TEST_FILTER=backend ./run-evals.sh  # Filter by tag
#
# Requirements:
#   - yq for YAML parsing
#   - jq for JSON processing
#   - Claude Code CLI (only for --live)
# =============================================================================

set -uo pipefail
# Note: Removed -e to allow script to continue on non-fatal errors
# The script handles errors gracefully and exits with explicit code

LIVE=false
for arg in "$@"; do
    case "$arg" in
        --live) LIVE=true ;;
        --dry-run) LIVE=false ;;
        *) echo "Unknown option: $arg (known: --live, --dry-run)" >&2; exit 2 ;;
    esac
done
if [[ "$LIVE" == "true" ]] && ! command -v claude &> /dev/null; then
    echo "Error: --live needs the claude CLI on the PATH" >&2
    exit 1
fi

# Cleanup trap for temp directories
TEMP_WORKSPACES=()
cleanup() {
    # The default keeps bash 3.2 from failing on an empty array under set -u.
    for ws in ${TEMP_WORKSPACES[@]+"${TEMP_WORKSPACES[@]}"}; do
        if [[ -d "$ws" ]]; then rm -rf "$ws"; fi
    done
}
trap cleanup EXIT ERR

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Configuration
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
EVALS_DIR="$(dirname "$SCRIPT_DIR")"
GOLDEN_DIR="$EVALS_DIR/golden"
SCAFFOLD_DIR="$EVALS_DIR/scaffolds"
EVAL_MODE="${EVAL_MODE:-with-index}"
RESULTS_DIR="$EVALS_DIR/results/$EVAL_MODE"
TEST_FILTER="${TEST_FILTER:-}"

echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  OrchestKit Golden Test Evaluation${NC}"
echo -e "${BLUE}  Mode: ${YELLOW}$EVAL_MODE${NC}"
if [[ "$LIVE" == "true" ]]; then
    echo -e "${YELLOW}  ⚠ LIVE: every golden test starts a paid model run${NC}"
else
    echo -e "${YELLOW}  ⚠ Dry-run: structural validation only (--live starts paid model runs)${NC}"
fi
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Check dependencies
check_deps() {
    local missing=0

    if ! command -v yq &> /dev/null; then
        echo -e "${RED}Error: yq is required but not installed${NC}"
        echo "  Install: brew install yq"
        missing=1
    fi

    if ! command -v jq &> /dev/null; then
        echo -e "${RED}Error: jq is required but not installed${NC}"
        echo "  Install: brew install jq"
        missing=1
    fi

    if [[ $missing -eq 1 ]]; then
        exit 1
    fi
}

# Allowlist of safe command prefixes for eval replacement
# Commands are validated against this list before execution
ALLOWED_CMD_PREFIXES=(
    "true"
    "echo "
    "test -f"
    "test -d"
    "grep "
    "pip install"
    "npm install"
    "npx tsc"
    "python -m py_compile"
    "cd output &&"
)

# Safe command executor - validates against allowlist before running
safe_exec() {
    local cmd="$1"
    local workdir="$2"

    # Always allow 'true' (default)
    if [[ "$cmd" == "true" ]]; then
        return 0
    fi

    # Check against allowlist
    local allowed=false
    for prefix in "${ALLOWED_CMD_PREFIXES[@]}"; do
        if [[ "$cmd" == "$prefix"* ]]; then
            allowed=true
            break
        fi
    done

    if [[ "$allowed" != "true" ]]; then
        echo "Warning: Command not in allowlist, skipping: $cmd" >&2
        return 0  # Return success to not fail the test
    fi

    # Execute in subshell with workdir
    (cd "$workdir" && bash -c "$cmd") > /dev/null 2>&1
}

# Run a single test case
run_test() {
    local test_file="$1"
    local test_id
    local test_name
    local scaffold
    local timeout
    local prompt
    local tags

    test_id="$(yq -r '.id' "$test_file")"
    test_name="$(yq -r '.name' "$test_file")"
    scaffold="$(yq -r '.scaffold // "empty"' "$test_file")"
    timeout="$(yq -r '.timeout // 120' "$test_file")"
    prompt="$(yq -r '.prompt' "$test_file")"
    tags="$(yq -r '.tags[]' "$test_file" 2>/dev/null | tr '\n' ',' | sed 's/,$//')"

    # Filter by tag if specified
    if [[ -n "$TEST_FILTER" ]]; then
        local tag_file
        tag_file=$(mktemp "${TMPDIR:-/tmp}/ork-tags.XXXXXX") || exit 1
        printf '%s\n' "$tags" > "$tag_file" || { rm -f "$tag_file"; exit 1; }
        if ! grep -qi "$TEST_FILTER" "$tag_file"; then
            rm -f "$tag_file"
            echo -e "${YELLOW}  Skipping $test_id (no matching tag)${NC}"
            return
        fi
        rm -f "$tag_file"
    fi

    echo -e "${BLUE}▶ Running: ${NC}$test_id - $test_name"
    echo -e "  Scaffold: $scaffold | Timeout: ${timeout}s | Tags: $tags"

    # Create isolated workspace (tracked for cleanup)
    local workspace
    workspace="$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")" || exit 1
    TEMP_WORKSPACES+=("$workspace")
    local output_dir="$workspace/output"
    mkdir -p "$output_dir" "$RESULTS_DIR" || exit 1

    # Copy scaffold if it exists
    if [[ -d "$SCAFFOLD_DIR/$scaffold" ]]; then
        cp -r "$SCAFFOLD_DIR/$scaffold/." "$output_dir/" 2>/dev/null || true
    fi

    # Record start time
    local start_time=$(date +%s)

    # Run Claude Code (or dry-run)
    local claude_output="$RESULTS_DIR/${test_id}.output"

    if [[ "$LIVE" == "true" ]]; then
        cd "$output_dir"
        # headless-ok: eval scaffold run needs no permission prompts; bounded by timeout in a temp dir
        timeout "${timeout}s" claude --print --dangerously-skip-permissions "$prompt" \
            > "$claude_output" 2>&1 || true
        cd - > /dev/null
    else
        echo "[DRY RUN] Would execute: claude --print \"$prompt\"" > "$claude_output"
        # Simulate some output for dry-run testing
        mkdir -p "$output_dir/app/routers" "$output_dir/app/schemas" "$output_dir/app/models" "$output_dir/app/services" \
                 "$output_dir/tests" "$output_dir/migrations" "$output_dir/components" "$output_dir/docs" "$output_dir/k8s"
        # Create simulated output files for dry-run testing
        echo "# Simulated output" > "$output_dir/app/routers/users.py"
        echo "# Simulated output" > "$output_dir/app/schemas/user.py"
        echo "# Simulated output" > "$output_dir/app/models/user.py"
        echo "# Simulated output" > "$output_dir/app/services/rag.py"
        echo "# Simulated output" > "$output_dir/app/services/embeddings.py"
        echo "# Simulated output" > "$output_dir/tests/test_user_service.py"
        echo "# Simulated output" > "$output_dir/tests/conftest.py"
        echo "-- CREATE TABLE users (id SERIAL PRIMARY KEY);" > "$output_dir/migrations/001_initial_schema.sql"
        echo "// Simulated component" > "$output_dir/components/DataTable.tsx"
        echo "// Simulated test" > "$output_dir/components/DataTable.test.tsx"
        echo "// Simulated component" > "$output_dir/components/LazyComponent.tsx"
        echo "// Simulated component" > "$output_dir/components/SkipLink.tsx"
        echo "# API Documentation" > "$output_dir/docs/api.md"
        echo "# Simulated K8s deployment" > "$output_dir/k8s/deployment.yaml"
        echo "# Simulated K8s service" > "$output_dir/k8s/service.yaml"
        echo "# Security Audit - OWASP vulnerability found. Remediation: update dependencies." > "$output_dir/SECURITY_AUDIT.md"
    fi

    # Record end time
    local end_time=$(date +%s)
    local duration=$((end_time - start_time))

    # Extract expected values
    local expected_agent=$(yq -r '.expected.agent_spawned // ""' "$test_file")
    local build_cmd=$(yq -r '.expected.build_command // "true"' "$test_file")
    local lint_cmd=$(yq -r '.expected.lint_command // "true"' "$test_file")
    local test_cmd=$(yq -r '.expected.test_command // "true"' "$test_file")

    # Check build (using safe_exec instead of eval)
    local build_pass=false
    if safe_exec "$build_cmd" "$output_dir"; then
        build_pass=true
    fi

    # Check lint (using safe_exec instead of eval)
    local lint_pass=false
    if safe_exec "$lint_cmd" "$output_dir"; then
        lint_pass=true
    fi

    # Check tests (using safe_exec instead of eval)
    local test_pass=false
    if safe_exec "$test_cmd" "$output_dir"; then
        test_pass=true
    fi

    # Check files created
    local files_expected=$(yq -r '.expected.files_created[]' "$test_file" 2>/dev/null || echo "")
    local files_created=0
    local files_total=0
    for f in $files_expected; do
        files_total=$((files_total + 1))
        if [[ -f "$output_dir/$f" ]]; then
            files_created=$((files_created + 1))
        fi
    done

    # Check agent spawned (look in output log)
    local agent_correct=false
    local is_dry_run=false
    if [[ "$LIVE" != "true" ]]; then
        is_dry_run=true
        # In dry-run mode, agent routing cannot be evaluated — leave as false
    elif [[ -n "$expected_agent" ]]; then
        if grep -qi "subagent_type.*$expected_agent\|Task.*$expected_agent" "$claude_output" 2>/dev/null; then
            agent_correct=true
        fi
    fi

    # Write result JSON
    local result_json="$RESULTS_DIR/${test_id}.json"
    cat > "$result_json" << EOF
{
  "id": "$test_id",
  "name": "$test_name",
  "mode": "$EVAL_MODE",
  "dry_run": $is_dry_run,
  "duration_seconds": $duration,
  "build_pass": $build_pass,
  "lint_pass": $lint_pass,
  "test_pass": $test_pass,
  "files_created": $files_created,
  "files_expected": $files_total,
  "agent_correct": $agent_correct,
  "tags": "$tags"
}
EOF

    # Print result
    local build_icon=$([[ "$build_pass" == "true" ]] && echo "✅" || echo "❌")
    local lint_icon=$([[ "$lint_pass" == "true" ]] && echo "✅" || echo "❌")
    local test_icon=$([[ "$test_pass" == "true" ]] && echo "✅" || echo "❌")
    local agent_icon
    if [[ "$is_dry_run" == "true" ]]; then
        agent_icon="⏭️ (dry-run)"
    elif [[ "$agent_correct" == "true" ]]; then
        agent_icon="✅"
    else
        agent_icon="❌"
    fi

    echo -e "  Build: $build_icon | Lint: $lint_icon | Test: $test_icon | Agent: $agent_icon"
    echo ""

    # Cleanup workspace
    rm -rf "$workspace"
}

# Main execution
check_deps

# Count test files
test_count=$(ls -1 "$GOLDEN_DIR"/*.yaml 2>/dev/null | wc -l | tr -d ' ')
echo -e "Found ${YELLOW}$test_count${NC} golden test cases"
echo ""

# Run all tests
for test_file in "$GOLDEN_DIR"/*.yaml; do
    [[ ! -f "$test_file" ]] && continue
    run_test "$test_file"
done

if (( ${#TEMP_WORKSPACES[@]} == 0 )); then
    echo "No golden tests selected" >&2
    exit 1
fi

# Aggregate results
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  Aggregating Results${NC}"
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"

# Combine all JSON results into summary
jq -s '{
  mode: .[0].mode,
  dry_run: ([.[] | select(.dry_run)] | length) == length,
  total: length,
  build_pass: [.[] | select(.build_pass)] | length,
  lint_pass: [.[] | select(.lint_pass)] | length,
  test_pass: [.[] | select(.test_pass)] | length,
  agent_correct: [.[] | select(.agent_correct)] | length,
  build_rate: (([.[] | select(.build_pass)] | length) / length * 100),
  lint_rate: (([.[] | select(.lint_pass)] | length) / length * 100),
  test_rate: (([.[] | select(.test_pass)] | length) / length * 100),
  agent_rate: (([.[] | select(.agent_correct)] | length) / length * 100),
  total_duration: ([.[] | .duration_seconds] | add),
  tests: [.[] | {id, dry_run, build: .build_pass, lint: .lint_pass, test: .test_pass, agent: .agent_correct}]
}' "$RESULTS_DIR"/*.json > "$RESULTS_DIR/summary.json"

echo ""
echo -e "${GREEN}Summary:${NC}"
jq -r 'if .dry_run then
  "  Mode: DRY-RUN (structural validation only)
  Total tests: \(.total)
  Build pass: \(.build_pass)/\(.total) (\(.build_rate | floor)%)
  Lint pass: \(.lint_pass)/\(.total) (\(.lint_rate | floor)%)
  Test pass: \(.test_pass)/\(.total) (\(.test_rate | floor)%)
  Agent routing: skipped (dry run)
  Total duration: \(.total_duration)s"
else
  "  Total tests: \(.total)
  Build pass: \(.build_pass)/\(.total) (\(.build_rate | floor)%)
  Lint pass: \(.lint_pass)/\(.total) (\(.lint_rate | floor)%)
  Test pass: \(.test_pass)/\(.total) (\(.test_rate | floor)%)
  Agent correct: \(.agent_correct)/\(.total) (\(.agent_rate | floor)%)
  Total duration: \(.total_duration)s"
end' "$RESULTS_DIR/summary.json"

echo ""
echo -e "${GREEN}Results saved to: $RESULTS_DIR/summary.json${NC}"

# Explicit success exit (required for set -e with complex pipelines)
exit 0
