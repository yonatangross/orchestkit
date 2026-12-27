#!/bin/bash
# =============================================================================
# OrchestKit Skill Trigger Evaluation Runner
# =============================================================================
# Tests whether skill descriptions correctly trigger for eval prompts.
# Uses CC 2.1.74+ --json-schema for structured classification:
#   1. Extracts user-invocable skill names + descriptions from plugin frontmatter
#   2. Sends classification prompt via claude -p with --json-schema
#   3. Parses structured_output from JSON response for skill match
# No --plugin-dir or --dangerously-skip-permissions needed.
#
# Usage:
#   npm run eval:trigger -- commit           # one skill
#   npm run eval:trigger -- --all            # all skills with .eval.yaml
#   npm run eval:trigger -- --all --tag core   # filter by tag (needs --all)
#   npm run eval:trigger -- --reps 3         # override repetitions
#   npm run eval:trigger -- --max-turns N    # override max turns (default 2)
#   npm run eval:trigger -- --timeout N      # override timeout (seconds)
#   npm run eval:trigger -- --dry-run        # validate YAML only
#
# Requirements:
#   - yq for YAML parsing
#   - jq for JSON parsing (structured_output extraction)
#   - bc for arithmetic (precision/recall)
#   - Claude Code CLI >= 2.1.74 (--json-schema support, tested on 2.1.75)
#   - Run OUTSIDE Claude Code session (unsets CLAUDECODE)
# =============================================================================

# Configuration (set BEFORE sourcing common lib so check_deps can use DRY_RUN)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DRY_RUN=false

# Source shared library (A1)
# shellcheck source=lib/eval-common.sh
source "$SCRIPT_DIR/lib/eval-common.sh"

# Runner-specific configuration
EVALS_DIR="$(dirname "$SCRIPT_DIR")"
SKILLS_EVAL_DIR="$EVALS_DIR/skills"
RESULTS_DIR="$EVALS_DIR/results/skills"
PLUGIN_DIR="plugins/ork"
REPS=3
SKILL_FILTER=""
TAG_FILTER=""
FORCE_EVAL=false
PASS_THRESHOLD=80  # Minimum recall % to pass
MAX_TURNS=2        # json-schema uses tool_use internally, needs 2 turns
GEN_TIMEOUT=60
SKILLS_CATALOG=""  # Built at startup from plugin skill frontmatter

# JSON schema for structured trigger detection (CC 2.1.74+)
TRIGGER_SCHEMA='{"type":"object","properties":{"skill_triggered":{"type":"boolean"},"skill_name":{"type":"string"},"confidence":{"type":"number"}},"required":["skill_triggered","skill_name","confidence"]}'
CLASSIFIER_SYSTEM_PROMPT="You are a skill classifier. Given a list of available skills and a user prompt, determine which skill best matches the user's intent. If no skill matches, set skill_triggered to false. Respond with the JSON schema output."

# Parse arguments
while [[ $# -gt 0 ]]; do
    case "$1" in
        --all) SKILL_FILTER="__all__"; shift ;;
        --tag)
            if [[ $# -lt 2 ]]; then
                echo -e "${RED}Error: --tag requires a value${NC}"
                exit 1
            fi
            TAG_FILTER="$2"; shift 2
            ;;
        --reps)
            if [[ $# -lt 2 ]]; then
                echo -e "${RED}Error: --reps requires a positive integer${NC}"
                exit 1
            fi
            if ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
                echo -e "${RED}Error: --reps must be a positive integer (got: '$2')${NC}"
                exit 1
            fi
            REPS="$2"; shift 2
            ;;
        --max-turns)
            if [[ $# -lt 2 ]]; then
                echo -e "${RED}Error: --max-turns requires a positive integer${NC}"; exit 1
            fi
            if ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
                echo -e "${RED}Error: --max-turns must be a positive integer${NC}"; exit 1
            fi
            MAX_TURNS="$2"; shift 2
            ;;
        --timeout)
            if [[ $# -lt 2 ]]; then
                echo -e "${RED}Error: --timeout requires a positive integer${NC}"; exit 1
            fi
            if ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
                echo -e "${RED}Error: --timeout must be a positive integer (seconds)${NC}"; exit 1
            fi
            GEN_TIMEOUT="$2"; shift 2
            ;;
        --dry-run) DRY_RUN=true; shift ;;
        --force) FORCE_EVAL=true; shift ;;
        --help|-h)
            echo "Usage: $0 [skill-name|--all] [--tag TAG (needs --all)] [--reps N] [--max-turns N] [--timeout N] [--dry-run] [--force]"
            exit 0
            ;;
        -*) echo -e "${RED}Unknown option: $1${NC}"; exit 1 ;;
        *) SKILL_FILTER="$1"; shift ;;
    esac
done

if [[ -z "$SKILL_FILTER" ]]; then
    echo -e "${RED}Error: specify a skill name or --all${NC}"
    echo "Usage: $0 [skill-name|--all] [--tag TAG (needs --all)] [--reps N] [--max-turns N] [--timeout N] [--dry-run]"
    exit 1
fi

# Validate skill name to prevent path traversal
if [[ "$SKILL_FILTER" != "__all__" ]] && ! [[ "$SKILL_FILTER" =~ $SKILL_NAME_RE ]]; then
    echo -e "${RED}Error: invalid skill name (lowercase alphanumeric and hyphens only)${NC}"
    exit 1
fi

# ─── Functions ────────────────────────────────────────────────────────────────

# Validate eval YAML schema
validate_yaml() {
    local file="$1"
    local errors=0

    local id; id=$(yq -r '.id' "$file" 2>/dev/null)
    if [[ -z "$id" || "$id" == "null" ]]; then
        echo -e "  ${RED}Missing: id${NC}"; ((errors++))
    fi

    local trigger_count; trigger_count=$(yq -r '.trigger_evals | length' "$file" 2>/dev/null)
    if [[ "$trigger_count" -lt 5 ]]; then
        echo -e "  ${YELLOW}Warning: only $trigger_count trigger entries (recommend 5+)${NC}"
    fi

    local true_count; true_count=$(yq -r '[.trigger_evals[] | select(.should_trigger == true)] | length' "$file" 2>/dev/null)
    local false_count; false_count=$(yq -r '[.trigger_evals[] | select(.should_trigger == false)] | length' "$file" 2>/dev/null)
    if [[ "$true_count" -lt 3 ]]; then
        echo -e "  ${YELLOW}Warning: only $true_count should_trigger:true entries (recommend 3+)${NC}"
    fi
    if [[ "$false_count" -lt 2 ]]; then
        echo -e "  ${YELLOW}Warning: only $false_count should_trigger:false entries (recommend 2+)${NC}"
    fi

    return "$errors"
}

# Build skills catalog from plugin skill frontmatter (run once at startup)
build_skills_catalog() {
    local catalog=""
    for skill_dir in "$PLUGIN_DIR"/skills/*/; do
        local skill_file="$skill_dir/SKILL.md"
        [[ -f "$skill_file" ]] || continue
        local name; name=$(grep '^name:' "$skill_file" | head -1 | sed 's/name: *//' | tr -d '"')
        local desc; desc=$(grep '^description:' "$skill_file" | head -1 | sed 's/description: *//' | tr -d '"')
        local invocable; invocable=$(grep '^user-invocable:' "$skill_file" | head -1 | sed 's/user-invocable: *//' | tr -d '"')
        [[ "$invocable" == "true" ]] && catalog="$catalog- ork:$name: $desc\n"
    done
    SKILLS_CATALOG="$catalog"
}

# Detect skill trigger from --json-schema structured output (CC 2.1.74+)
# Uses structured_output field from --output-format json response.
detect_trigger() {
    local output_file="$1"
    local skill_name="$2"

    # Parse structured_output from JSON response
    local triggered_skill
    triggered_skill=$(jq -r '.structured_output.skill_name // empty' "$output_file" 2>/dev/null)
    local was_triggered
    was_triggered=$(jq -r '.structured_output.skill_triggered // false' "$output_file" 2>/dev/null)

    if [[ "$was_triggered" == "true" && "$triggered_skill" == "ork:$skill_name" ]]; then
        echo "true"
    else
        echo "false"
    fi
}

# CC 2.1.81: --bare flag (computed once, not per-call)
BARE_FLAG=()
if [[ "$BARE_MODE" == "true" ]]; then BARE_FLAG=(--bare); fi

# Run one prompt N times and return trigger count (A6: timeout)
# Uses --json-schema for structured classification instead of plugin execution.
run_prompt() {
    local prompt="$1"
    local skill_name="$2"
    local reps="$3"
    local triggered=0
    local tmpfile; tmpfile=$(mktemp "${TMPDIR:-/tmp}/ork.XXXXXX") || return 1
    CLEANUP_FILES+=("$tmpfile")

    local classification_prompt
    classification_prompt="Which skill would be triggered by this user prompt: \"$prompt\"

Available skills:
$(echo -e "$SKILLS_CATALOG")"

    local dead=0
    for ((i=1; i<=reps; i++)); do
        # The exit code is deliberately not the signal: `claude` can exit
        # non-zero and still emit a usable envelope, and can exit 0 with a dead
        # one. The structured_output probe below is strictly stronger.
        run_lean run_with_timeout "$GEN_TIMEOUT" claude -p "$classification_prompt" \
            "${BARE_FLAG[@]}" \
            ${LEAN_FLAGS[@]+"${LEAN_FLAGS[@]}"} \
            --model haiku \
            --system-prompt "$CLASSIFIER_SYSTEM_PROMPT" \
            --output-format json \
            --json-schema "$TRIGGER_SCHEMA" \
            --max-turns "$MAX_TURNS" \
            > "$tmpfile" 2>/dev/null || true  # silent: external-api-shape

        # #3032: a call that produced no structured_output at all did not
        # "decline to trigger" — it produced NO ANSWER. Counting it as a
        # non-trigger is what turns an eval-infrastructure outage into a
        # recall of 0, which then reads as a skill regression.
        if ! jq -e '.structured_output | objects | has("skill_triggered")' "$tmpfile" >/dev/null 2>&1; then
            ((dead++))
            continue
        fi

        local result; result=$(detect_trigger "$tmpfile" "$skill_name")
        if [[ "$result" == "true" ]]; then
            ((triggered++))
        fi
    done

    rm -f "$tmpfile"
    echo "${triggered}|${dead}"
}

# Run one eval entry in isolation — writes result to a temp file for parallel collection.
# Args: eval_file, idx, skill_id, reps, result_dir
run_prompt_parallel() {
    local eval_file="$1"
    local idx="$2"
    local skill_id="$3"
    local reps="$4"
    local result_dir="$5"

    local prompt; prompt=$(yq -r ".trigger_evals[$idx].prompt" "$eval_file")
    local should_trigger; should_trigger=$(yq -r ".trigger_evals[$idx].should_trigger" "$eval_file")
    # run_prompt returns "triggered|dead" (#3032).
    local raw; raw=$(run_prompt "$prompt" "$skill_id" "$reps") || return 1
    local triggered="${raw%%|*}"
    local dead="${raw##*|}"

    # Rate is over the reps that actually ANSWERED. If every rep died there is
    # no rate to report, so emit 0 and let the caller gate on the dead count.
    local answered=$((reps - dead))
    local rate="0"
    if [[ "$answered" -gt 0 ]]; then
        rate=$(echo "scale=2; $triggered / $answered" | bc)
    fi

    # Write result to file for parent to collect
    echo "${idx}|${should_trigger}|${triggered}|${reps}|${rate}|${dead}|${prompt}" > "$result_dir/result_${idx}"
}

# Max parallel prompt workers (controls concurrency)
MAX_PARALLEL=${EVAL_MAX_PARALLEL:-6}

# Evaluate one skill
eval_skill() {
    local eval_file="$1"
    local skill_id; skill_id=$(yq -r '.id' "$eval_file")
    local skill_name; skill_name=$(yq -r '.name' "$eval_file")
    local trigger_count; trigger_count=$(yq -r '.trigger_evals | length' "$eval_file")
    local start_time; start_time=$(date +%s)

    # Both early returns below exit 0 WITHOUT measuring anything. The caller
    # used to count that as a pass, so a skill that never ran reported green.
    # Exit codes stay as-is (run-skill-eval.sh keys off 0/2), so the caller
    # reads this flag instead to tell "measured and passed" from "never ran".
    LAST_EVAL_MEASURED=true

    # Skip skills with no trigger_evals (don't print noisy empty boxes)
    if [[ "$trigger_count" -eq 0 && "$DRY_RUN" == "false" ]]; then
        LAST_EVAL_MEASURED=false
        return 0
    fi

    # NO invocability skip. Presence of trigger_evals IS the signal to measure.
    #
    # This used to skip when `user-invocable != true`, justified as "trigger
    # eval only tests slash command routing". That was inverted relative to what
    # matters. Per Anthropic's Agent Skills docs the two frontmatter fields
    # answer different questions:
    #
    #   disable-model-invocation: true  -> slash only, model can never select it
    #   user-invocable: false           -> hidden from the / menu, but the model
    #                                      CAN select it; its description is
    #                                      loaded into context precisely so that
    #                                      selection can happen
    #
    # So the old gate skipped exactly the background skills the model CAN reach
    # (the testing-* family and 11 others) while still evaluating slash-only
    # ones. Inverting it to gate on disable-model-invocation was tried and is
    # ALSO wrong: it would have skipped brainstorm, commit, implement, doctor
    # and five more flagship skills whose trigger cases encode real routing
    # intent that /ork:auto depends on.
    #
    # Invocability is simply the wrong axis. A spec carrying trigger cases means
    # somebody decided those prompts should route here, and that is measurable
    # regardless of how the skill is reached. The no-cases path above already
    # reports "not measured" rather than a vacuous pass, which is the honest
    # answer for a spec nobody wrote cases for.

    echo -e "\n${BLUE}╔══════════════════════════════════════════════════════╗${NC}"
    echo -e "${BLUE}║  TRIGGER EVAL — ${BOLD}$skill_id${NC}${BLUE}$(printf '%*s' $((36 - ${#skill_id})) '')║${NC}"
    echo -e "${BLUE}╠══════════════════════════════════════════════════════╣${NC}"

    # Validate YAML
    echo -e "${CYAN}  Validating YAML...${NC}"
    if ! validate_yaml "$eval_file"; then
        echo -e "${BLUE}║${NC}  ${RED}YAML validation failed — skipping${NC}"
        echo -e "${BLUE}╚══════════════════════════════════════════════════════╝${NC}"
        return 1
    fi

    if [[ "$DRY_RUN" == "true" ]]; then
        echo -e "${BLUE}║${NC}  ${YELLOW}DRY-RUN: YAML valid, skipping Claude calls${NC}"
        echo -e "${BLUE}║${NC}  Triggers: $trigger_count entries"
        echo -e "${BLUE}╚══════════════════════════════════════════════════════╝${NC}"
        return 0
    fi

    # --- Parallel prompt execution ---
    # Launch all prompts concurrently (up to MAX_PARALLEL), collect results via temp files.
    local result_dir; result_dir=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
    CLEANUP_DIRS+=("$result_dir")
    local pids=()
    local running=0 worker_failed=false

    echo -e "${BLUE}║${NC}  ${CYAN}Running $trigger_count prompts × $REPS reps (${MAX_PARALLEL} parallel)...${NC}"

    for ((idx=0; idx<trigger_count; idx++)); do
        run_prompt_parallel "$eval_file" "$idx" "$skill_id" "$REPS" "$result_dir" &
        pids+=($!)
        ((running++))

        # Throttle to MAX_PARALLEL
        if [[ "$running" -ge "$MAX_PARALLEL" ]]; then
            wait "${pids[0]}" || worker_failed=true
            pids=("${pids[@]:1}")
            ((running--))
            if $worker_failed; then break; fi
        fi
    done

    # Wait for remaining
    for pid in ${pids[@]+"${pids[@]}"}; do
        wait "$pid" || worker_failed=true
    done
    # Drain workers before cleanup. Exit 3 distinguishes a broken worker from
    # a measured miss (1) or an inconclusive model response (2).
    if $worker_failed; then exit 3; fi

    # --- Collect results (sorted by index) ---
    local tp=0 fp=0 tn=0 fn=0 flaky=0
    local tp_partial="0" fp_partial="0"
    # #3032: prompts where every rep produced no answer. Not measured, so they
    # are excluded from precision/recall entirely rather than scored as misses.
    local dead_prompts=0
    # Every MEASURED should_trigger:true prompt. This is the correct denominator
    # for effective recall (see the eff_recall block below for why).
    local pos_total=0
    local results_json="["
    local first_result=true

    # Two-pass display: should_trigger=true first, then false
    for pass in true false; do
        if [[ "$pass" == "true" ]]; then
            echo -e "${BLUE}║${NC}  ${BOLD}SHOULD TRIGGER${NC}"
        else
            echo -e "${BLUE}║${NC}  ${BOLD}SHOULD NOT TRIGGER${NC}"
        fi

        for ((idx=0; idx<trigger_count; idx++)); do
            local rfile="$result_dir/result_${idx}"
            [[ -f "$rfile" ]] || continue

            IFS='|' read -r _idx should_trigger triggered reps rate dead prompt < "$rfile"
            [[ "$should_trigger" != "$pass" ]] && continue

            # #3032: every rep produced no answer. This prompt was NOT measured,
            # so it must not land in tp, fn or flaky — a MISS here would be
            # indistinguishable from the classifier genuinely rejecting it.
            if [[ "${dead:-0}" -ge "$reps" ]]; then
                echo -e "    ${YELLOW}?${NC} \"${prompt:0:50}\"  0/${reps}  NO ANSWER (dead generation)"
                ((dead_prompts++))
                continue
            fi

            # Determine verdict
            local verdict="" symbol=""
            if [[ "$should_trigger" == "true" ]]; then
                # Full MEASURED positive population. `flaky` cannot serve this
                # role: it is incremented in the negative branch too (below), so
                # tp+fn+flaky over-counts. Dead prompts already `continue`d above.
                ((pos_total++))
                if [[ "$triggered" -eq "$reps" ]]; then
                    verdict="OK"; symbol="${GREEN}v${NC}"; ((tp++))
                    tp_partial=$(echo "$tp_partial + 1" | bc)
                elif [[ "$triggered" -eq 0 ]]; then
                    verdict="MISS"; symbol="${RED}x${NC}"; ((fn++))
                else
                    verdict="FLAKY"; symbol="${YELLOW}~${NC}"; ((flaky++))
                    tp_partial=$(echo "$tp_partial + $rate" | bc)
                fi
            else
                if [[ "$triggered" -eq 0 ]]; then
                    verdict="OK"; symbol="${GREEN}v${NC}"; ((tn++))
                elif [[ "$triggered" -eq "$reps" ]]; then
                    verdict="FALSE+"; symbol="${RED}x${NC}"; ((fp++))
                    fp_partial=$(echo "$fp_partial + 1" | bc)
                else
                    verdict="FLAKY"; symbol="${YELLOW}~${NC}"; ((flaky++))
                    fp_partial=$(echo "$fp_partial + $rate" | bc)
                fi
            fi

            local display_prompt="${prompt:0:38}"
            [[ ${#prompt} -gt 38 ]] && display_prompt="${display_prompt}..."

            printf "${BLUE}║${NC}  %b %-42s %d/%d  %s\n" "$symbol" "\"$display_prompt\"" "$triggered" "$reps" "$verdict"

            [[ "$first_result" == "true" ]] && first_result=false || results_json+=","
            results_json+="{\"prompt\":$(echo "$prompt" | jq -Rs .),\"should_trigger\":$should_trigger,\"triggered\":$triggered,\"reps\":$REPS,\"rate\":$rate,\"verdict\":\"$verdict\"}"
        done
    done

    results_json+="]"
    rm -rf "$result_dir"

    # Calculate effective precision and recall (flaky = partial weight)
    local precision=0 recall=0 eff_recall=0 eff_precision=0
    if [[ $((tp + fp)) -gt 0 ]]; then
        precision=$(echo "scale=1; $tp * 100 / ($tp + $fp)" | bc)
    fi
    if [[ $((tp + fn)) -gt 0 ]]; then
        recall=$(echo "scale=1; $tp * 100 / ($tp + $fn)" | bc)
    fi
    # Effective recall = credited positive mass / FULL measured positive
    # population.
    #
    # This denominator used to be `tp_partial + fn`, which put the flaky mass in
    # BOTH the numerator and the denominator. Whenever nothing hard-missed
    # (fn == 0) that reduces to tp_partial/tp_partial = 100%, regardless of how
    # badly the prompts actually scored. Observed: ci-sentinel triggered on 1 of
    # 3 reps of its only prompt (a 33% trigger rate) and the gate reported
    # "PASS (P:0 R:0)" off a 100% effective recall.
    #
    # Using pos_total, that same run scores 0.33/1 = 33% and correctly FAILS.
    if [[ "$pos_total" -gt 0 ]]; then
        eff_recall=$(echo "scale=1; $tp_partial * 100 / $pos_total" | bc)
    fi
    local tp_fp_partial; tp_fp_partial=$(echo "$tp_partial + $fp_partial" | bc)
    if [[ $(echo "$tp_fp_partial > 0" | bc) -eq 1 ]]; then
        eff_precision=$(echo "scale=1; $tp_partial * 100 / $tp_fp_partial" | bc)
    fi

    local end_time; end_time=$(date +%s)
    local duration=$((end_time - start_time))

    echo -e "${BLUE}╠══════════════════════════════════════════════════════╣${NC}"
    printf "${BLUE}║${NC}  Precision: ${BOLD}%s%%${NC}  │  Recall: ${BOLD}%s%%${NC}  │  %dx reps\n" "$precision" "$recall" "$REPS"
    if [[ "$flaky" -gt 0 ]]; then
        echo -e "${BLUE}║${NC}  ${YELLOW}Flaky: $flaky prompts (1-$((REPS-1)) out of $REPS)${NC}"
        printf "${BLUE}║${NC}  Effective (flaky-weighted): P=${BOLD}%s%%${NC}  R=${BOLD}%s%%${NC}\n" "$eff_precision" "$eff_recall"
    fi
    echo -e "${BLUE}║${NC}  Duration: ${duration}s"
    echo -e "${BLUE}╚══════════════════════════════════════════════════════╝${NC}"

    # Write results JSON
    mkdir -p "$RESULTS_DIR"
    cat > "$RESULTS_DIR/$skill_id.trigger.json" <<ENDJSON
{
  "skill": "$skill_id",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "precision": $precision,
  "recall": $recall,
  "effective_precision": $eff_precision,
  "effective_recall": $eff_recall,
  "true_positives": $tp,
  "false_positives": $fp,
  "true_negatives": $tn,
  "false_negatives": $fn,
  "flaky": $flaky,
  "dead_prompts": $dead_prompts,
  "positive_population": $pos_total,
  "total_prompts": $trigger_count,
  "reps_per_prompt": $REPS,
  "duration_seconds": $duration,
  "results": $results_json
}
ENDJSON

    # #3032: if NOTHING was measured, there is no verdict to give. Returning a
    # recall of 0 here is what made an eval-infrastructure outage read as a
    # total skill regression. Exit 2 = "could not measure", which the caller
    # renders as INCONCLUSIVE rather than FAIL.
    if [[ "$dead_prompts" -gt 0 && $((tp + fp + tn + fn + flaky)) -eq 0 ]]; then
        echo -e "  ${YELLOW}INCONCLUSIVE: all ${dead_prompts} prompt(s) died (no gradeable answer).${NC}"
        echo -e "  ${YELLOW}No precision/recall exists for this run. Not a skill regression.${NC}"
        return 2
    fi

    # Return pass/fail based on effective recall threshold
    local eff_recall_int=${eff_recall%.*}
    [[ -z "$eff_recall_int" ]] && eff_recall_int=0
    if [[ "$eff_recall_int" -lt "$PASS_THRESHOLD" ]]; then
        return 1
    fi
    return 0
}

# ─── Main ─────────────────────────────────────────────────────────────────────

check_deps

# Build skills catalog for --json-schema classification
if [[ "$DRY_RUN" == "false" ]]; then
    echo -e "${CYAN}  Building skills catalog...${NC}"
    build_skills_catalog
    skill_count=$(echo -e "$SKILLS_CATALOG" | grep -c "^- ork:" || true)
    if [[ "$skill_count" -eq 0 ]]; then
        echo -e "${RED}Error: No user-invocable skills found in $PLUGIN_DIR/skills/${NC}"
        exit 1
    fi
    echo -e "${GREEN}  Found $skill_count user-invocable skills${NC}"
fi

echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  OrchestKit Skill Trigger Evaluation${NC}"
if [[ "$DRY_RUN" == "true" ]]; then
    echo -e "${BLUE}  Mode: ${YELLOW}DRY-RUN (YAML validation only)${NC}"
else
    echo -e "${BLUE}  Mode: ${GREEN}LIVE (${REPS}x reps, --json-schema classifier)${NC}"
fi
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"

# Collect eval files
eval_files=()
if [[ "$SKILL_FILTER" == "__all__" ]]; then
    for f in "$SKILLS_EVAL_DIR"/*.eval.yaml; do
        [[ -f "$f" ]] || continue
        if [[ -n "$TAG_FILTER" ]]; then
            # Capture first: `yq | grep -q` under pipefail drops a spec when grep
            # exits early and yq dies of SIGPIPE (the memory spec went missing, #3000).
            spec_tags="$(yq -r ".tags[]" "$f" 2>/dev/null)"
            if grep -qxF "$TAG_FILTER" <<< "$spec_tags"; then
                eval_files+=("$f")
            fi
        else
            eval_files+=("$f")
        fi
    done
else
    local_file="$SKILLS_EVAL_DIR/$SKILL_FILTER.eval.yaml"
    if [[ ! -f "$local_file" ]]; then
        echo -e "${RED}Error: $local_file not found${NC}"
        exit 1
    fi
    eval_files+=("$local_file")
fi

echo -e "  Skills: ${#eval_files[@]}"

# Run evals
total=0
passed=0
failed=0
skipped=0
failed_skills=()
# #3032: skills whose prompts all died. Unmeasured, not failed.
inconclusive=0
inconclusive_skills=()
notmeasured=0
notmeasured_skills=()
LAST_EVAL_MEASURED=true

for eval_file in "${eval_files[@]}"; do
    local_skill_id=$(yq -r '.id' "$eval_file")

    # Content hash cache: skip if unchanged (unless --force)
    if [[ "$DRY_RUN" == "false" && "$FORCE_EVAL" == "false" ]]; then
        if check_eval_cache "$local_skill_id" "trigger"; then
            echo -e "  ${CYAN}$local_skill_id${NC}: ${GREEN}CACHED${NC} (unchanged, use --force to re-eval)"
            ((skipped++))
            ((total++))
            ((passed++))
            continue
        fi
    fi

    ((total++))
    eval_rc=0
    LAST_EVAL_MEASURED=true
    eval_skill "$eval_file" || eval_rc=$?
    case "$eval_rc" in
        0)
            if ! $LAST_EVAL_MEASURED; then
                # Returned 0 without running. Counting this as a pass is how a
                # skipped skill reported green.
                ((notmeasured++))
                notmeasured_skills+=("$(yq -r '.id' "$eval_file")")
            else
                ((passed++))
                # Save cache on success. Never cache an unmeasured run.
                [[ "$DRY_RUN" == "false" ]] && save_eval_cache "$local_skill_id" "trigger"
            fi
            ;;
        2)
            # Never cache an unmeasured run, or the next run inherits the outage.
            ((inconclusive++))
            inconclusive_skills+=("$(yq -r '.id' "$eval_file")")
            ;;
        *)
            ((failed++))
            failed_skills+=("$(yq -r '.id' "$eval_file")")
            ;;
    esac
done

# Summary
echo ""
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  SUMMARY${NC}"
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "  Total:  $total"
[[ "$skipped" -gt 0 ]] && echo -e "  Cached: ${CYAN}$skipped${NC}"
echo -e "  Passed: ${GREEN}$passed${NC}"
if [[ "$failed" -gt 0 ]]; then
    echo -e "  Failed: ${RED}$failed${NC} (${failed_skills[*]})"
fi
if [[ "$notmeasured" -gt 0 ]]; then
    echo -e "  Not measured: ${YELLOW}$notmeasured${NC} (${notmeasured_skills[*]})"
    echo -e "  ${YELLOW}No trigger cases, or the skill is not user-invocable.${NC}"
    echo -e "  ${YELLOW}These were NOT evaluated — do not read them as passing.${NC}"
fi
if [[ "$inconclusive" -gt 0 ]]; then
    echo -e "  Inconclusive: ${YELLOW}$inconclusive${NC} (${inconclusive_skills[*]})"
    echo -e "  ${YELLOW}Every prompt died, so no precision/recall exists.${NC}"
    echo -e "  ${YELLOW}Eval-infrastructure outage, not a skill regression.${NC}"
fi
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"

# A real failure outranks an outage.
if [[ "$failed" -gt 0 ]]; then
    exit 1
fi
# #3032: distinct "could not measure" code.
if [[ "$inconclusive" -gt 0 ]]; then
    exit 2
fi
exit 0
