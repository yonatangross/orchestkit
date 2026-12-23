---
description: "Health check of OrchestKit and the project: hooks, skills, MCP, permissions. Use for doctor checks or pre-release health. Not CC's built-in /doctor."
argument-hint: "[--verbose] | denials <transcript.jsonl>"
disable-model-invocation: false
model: haiku
effort: low
context: inherit
user-invocable: true
name: doctor
allowed-tools: "Bash Read Grep Glob AskUserQuestion Write"
---

## Before running a script from this command (Cursor)

Cursor does not tell a command where this plugin is installed. Run plugin scripts only from the installed plugin directory, never by a relative `skills/...` or `hooks/...` path.

Find the installed plugin directory first:

```bash
(
  ork_ws="$(pwd -P)"
  ork_home="$(cd "$HOME" 2>/dev/null && pwd -P)"
  ork_base="$(cd "$HOME/.cursor/plugins" 2>/dev/null && pwd -P)"
  ork_above=""
  case "$ork_home/" in ("$ork_ws"/*) ork_above=1 ;; esac
  ork_pick() {
    ork_best=""
    ork_best_pj=""
    while IFS= read -r ork_pj; do
      ork_r="$(cd "${ork_pj%/.cursor-plugin/plugin.json}" && pwd -P)" || continue
      case "$ork_r/" in ("$ork_base"/*) ;; (*) continue ;; esac
      if [ -z "$ork_above" ]; then
        case "$ork_r/" in ("$ork_ws"/*) continue ;; esac
      fi
      case "$ork_ws/" in ("$ork_r"/*) continue ;; esac
      grep -Eq '^  "name"[[:space:]]*:[[:space:]]*"ork"' "$ork_pj" || continue
      [ -d "$ork_r/skills/doctor" ] || continue
      if [ -z "$ork_best" ] || [ "$ork_pj" -nt "$ork_best_pj" ]; then
        ork_best="$ork_r"
        ork_best_pj="$ork_pj"
      fi
    done
    [ -n "$ork_best" ] && printf '%s\n' "$ork_best"
  }
  ork_real=""
  if [ -n "$ork_base" ]; then
    ork_real="$(find "$ork_base" -maxdepth 6 -type f -path '*/.cursor-plugin/plugin.json' 2>/dev/null | ork_pick)"
  fi
  [ -n "$ork_real" ] || { echo "REFUSED: no installed OrchestKit plugin with this skill under ~/.cursor/plugins"; exit 3; }
  echo "ORK_PLUGIN_DIR=$ork_real"
)
```

Run a script only when this prints `ORK_PLUGIN_DIR=<dir>`, and use that `<dir>` in place of `<ORK_PLUGIN_DIR>` below. If it prints `REFUSED: ...`, stop and tell the user the reason.

# Auto-generated from skills/doctor/SKILL.md
# Source: https://github.com/yonatangross/orchestkit


# OrchestKit Health Diagnostics

Host-neutral workflow. Invoke by skill name (`doctor`). Claude Code slash routing and `.claude/chain` live in `skills/doctor/references/claude-code.md`.

## Argument Resolution

```python
FLAGS = "$ARGUMENTS"         # Full argument string, e.g., "--verbose" or "--json"
FLAG = "$ARGUMENTS[0]"       # First token: -v, --verbose, --json, --category=X
# $ARGUMENTS[0], $ARGUMENTS[1] for indexed access (CC 2.1.59)
```

For `doctor denials <transcript.jsonl>`, skip the scope prompt. From the session's project directory run `python3 "<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-denials.py" "<transcript.jsonl>"` on the specified local file. Read `permissionDecision` first. A `permission-rule` kind alone is inconclusive. Report the line and layer. Separate user refusals, safety checks, classifier blocks, classifier outages and mode restrictions. Interruptions and cancellations do not count as denials. Keep unknowns unknown. Never paste a transcript, rule value or command.

For Bash, each candidate identifies a zero-based `permissions.deny` entry in current user, project or local settings. For `flagSettings`, append `--settings "<session-settings-file>"` only when the session's settings path is known. Otherwise report that scope as unavailable. Split its pattern at stars, counting empty pieces. Each literal points to its masked command fragment by zero-based character range, end excluded. Ranges are relative to the whole command or the named subcommand (numbered from one). The scanner handles simple unquoted shell separators, with no shell execution. Wildcard contents stay private. These are possible matches, especially if settings changed. Escaped stars, shell rewrites and managed rules are outside this check. Exit 2 means incomplete evidence.

Subcommand labels are approximate. The first `<<` ends splitting. Treat the remaining segment as text after a heredoc. A match there can be message data. When several results share a row, a missing or ambiguous tool ID leaves the decision unattributed.

Doctor combines evidence by call ID, even across rows. A successful result takes precedence. An untargeted decision can add at most one unattributed denial when no call on its row was denied and an eligible error remains or the row has no results. The refusal text fallback checks the first 4 KiB of each error result across text blocks.

Doctor reads the transcript once and reports in line order after the scan. A successful call keeps only its ID and a success marker. A batch replay preserves a unique pairing by ID.

Doctor skips malformed lines and lines over 4 MiB, reports how many it skipped and exits 2. Larger settings files are unavailable. If stored transcript text exceeds 64 MiB in UTF-8, Doctor stops with exit 2 and prints `scan incomplete: too much to track` without partial findings or counts.

## STEP 0: Choose Scope (AskUserQuestion — M118 #1464)

A full doctor run takes ~20s. Most invocations only need one slice. Ask the user up-front so voice-flow shortcuts ("just the MCPs") map cleanly:

```python
# Skip the prompt when an explicit scope arg or env override is present:
#   doctor cc      → skip, use cc-only
#   doctor mcp     → skip, use mcp-only
#   doctor plugin  → skip, use plugin-only
#   ORK_DOCTOR_SCOPE=all (or any of the above) → skip, use the env value
#
# Otherwise, ask:
AskUserQuestion(questions=[{
  "question": "What should doctor check?",
  "header": "Scope",
  "options": [
    {"label": "Everything (default)", "description": "Full system health — ~20s; runs all 15 categories"},
    {"label": "CC version & features only", "description": "Categories 10 + 13 + 14; ~3s — for 'is my CC up to date?'"},
    {"label": "MCP servers only", "description": "Category 12 (incl. pinning sub-check); ~5s — for 'are MCPs working?'"},
    {"label": "Plugin health only", "description": "Categories 0-3 + 5 (skills, agents, hooks, build); ~8s — for 'after npm run build'"}
  ]
}])
```

Skip the prompt entirely when the scope is unambiguous from the invocation. The fast scopes (3-8s) are 3-7× faster than the full run — voice users say "just the MCPs" and get a 5s answer.

## Overview

The `doctor` command performs comprehensive health checks on your OrchestKit installation. It auto-detects installed plugins and validates 16 categories:

1. **Installed Plugins** - Detects ork plugin
2. **Skills Validation** - Frontmatter, references, token budget (dynamic count)
3. **Agents Validation** - Frontmatter, tool refs, skill refs (dynamic count)
4. **Hook Health** - Registration, bundles, async patterns
5. **Permission Rules** - Detects unreachable rules
6. **Schema Compliance** - Validates JSON files against schemas
7. **Coordination System** - Checks lock health and registry integrity
8. **Context Budget** - Monitors token usage against budget
9. **Memory System** - Native memory files: index budget, index and files drift
10. **Claude Code Version** - Validates CC >= the `supported_floor` in `shared/cc-support.json` (read it; it is the single source). Everything the old "recommends 2.1.154+" note gated (`xhigh` effort, `/ultrareview`, stream-json `plugin_errors`) is floor-guaranteed now, so there is nothing left to recommend
11. **External Dependencies** - Checks optional tool availability (agent-browser), plus one line per peer skill installed from another marketplace: `typesafe@typesafe-ai` installed version against the marketplace's, via `<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-peer-skill.py` (missing marketplace and missing plugin are separate verdicts, the vendor's update commands are the fix text; #4233)
12. **MCP Status** - Active vs disabled vs misconfigured, API key presence for paid MCPs. CC 2.1.110: detects duplicate definitions across config scopes. Sub-check warns when HIGH-tier servers resolve to `@latest` in `.mcp.json` (closes #1462)
13. **Plugin Validate** - Runs `claude plugin validate` for official CC frontmatter + hooks.json validation (CC >= 2.1.77)
14. **Effort/Model Compatibility** - Warns only when `xhigh` effort is configured AND the active model is provably unable to run it. Silent otherwise, because the fallback itself is silent
15. **Sandbox Posture** - CC Bash-sandbox on/off across all four settings scopes (incl. `~/.claude/settings.json`, where real configs usually live), with a `/sandbox` nudge; sub-check 15b queries the macOS unified log for recent sandbox deny events (fail-closed: a denied log query reports UNOBSERVABLE, never zero)
16. **Operator Settings Posture** - Detects security controls that a plugin bundle **cannot** carry (credential-read deny rules, the `sandbox` block, `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`) and are therefore missing unless the operator wrote them into their own settings

## When to Use

- After installing or updating OrchestKit
- When hooks aren't firing as expected
- Before deploying to a team environment
- When debugging coordination issues
- After running `npm run build`

## Quick Start

```bash
doctor           # Standard health check
doctor -v        # Verbose output
doctor --json    # Machine-readable for CI
```

## CLI Options

| Flag | Description |
|------|-------------|
| `-v`, `--verbose` | Detailed output per check |
| `--json` | JSON output for CI integration |
| `--category=X` | Run only specific category |

## Health Check Categories

> **Detailed check procedures**: Load `Read("skills/doctor/rules/diagnostic-checks.md")` for bash commands and validation logic per category.
>
> **MCP-specific checks**: Load `Read("skills/doctor/rules/mcp-status-checks.md")` for credential validation and misconfiguration detection.
>
> **Output examples**: Load `Read("skills/doctor/references/health-check-outputs.md")` for sample output per category.

### Categories 0-3: Core Validation

| Category | What It Checks | Reference |
|----------|---------------|-----------|
| **0. Installed Plugins** | Run `<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-peer-skill.py --retired` and show each warning verbatim. Never uninstall. Run `<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-plugin-scopes.cjs` (below). Count installed skills and agents | load `skills/doctor/rules/diagnostic-checks.md` |
| **1. Skills** | Frontmatter, context field, token budget, links, **activation-channel reachability** (no orphaned user-invocable skills) | load `skills/doctor/references/skills-validation.md` |
| **2. Agents** | Frontmatter, model, skill refs, tool refs | load `skills/doctor/references/agents-validation.md` |
| **3. Hooks** | Report “ork has no hooks, by design”. In Claude Code, warn when ork-guards is absent or disabled, with the line from the reference. For enabled ork-guards, run the timed Node startup check and inspect its settings. | load `skills/doctor/references/hook-validation.md` |

> **Plugin scopes and unattended updates (category 0, #5955, #5956):** from the session's project directory run `node "<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-plugin-scopes.cjs"` and show each line, with the commands under it, as printed. It reads only and runs no plugin command. It warns when a plugin has copies with different versions that apply to this folder (same version at two scopes is one info line), names the record Claude Code selects (measured, not proof that it loaded) and prints `claude plugin update` commands. It also warns when ork-guards is installed but off or without its folder, when ork is 13.0.0 or newer and ork-guards is missing, and when ork is below 13.0.0, ork-guards is missing and marketplace auto-update is on for orchestkit. Category 3 can find the same missing guards: report that once. Exit 0 clean, 1 warning, 2 could not check: report `UNOBSERVABLE` as unknown, never as pass. Load `skills/doctor/references/plugin-scopes.md` to explain a result.

> **Activation-channel orphans (repo / pre-release):** a user-invocable skill should be reachable by more than a human typing it — via a chain (another skill references `/ork:<skill>`), a subagent grant (`skills:` in `src/agents/*.md`), or a background trigger. A skill with none is an "island" that silently rots. In a repo checkout, run `npm run test:manifests:channels` (gated in CI via `test:manifests`). Fix an island by wiring any one channel, or add it to `STANDALONE_ALLOWLIST` with a justification.

### Categories 4-5: System Health

| Category | What It Checks | Reference |
|----------|---------------|-----------|
| **4. Memory** | native memory status (index and files drift); auto-memory MEMORY.md index budget; per-agent `.claude/agent-memory/NAME/MEMORY.md` (orphans, staleness, 150-line warn, secret/PII) | load `skills/doctor/references/memory-health.md` and `skills/doctor/references/agent-memory-dir.md` |
| **5. Build** | plugins/ sync with src/, manifest counts, orphans | load `skills/doctor/rules/diagnostic-checks.md` |

> **Analytics writer liveness (System Health):** only the optional ork-guards plugin writes under `~/.claude/analytics/`: its hook runner writes hook-timing, and mcp-transforms gets a row only when MCP output redaction is on and a result was changed, so a quiet or missing mcp-transforms file is normal: leave it out of the comparison. The skill-usage and agent-usage files are history: no hook writes them since 11.0, so do not flag them. In an older install a writer can die silently while its siblings stay hot — observed once for four months (skill-usage.jsonl, 2026-03 to 2026-07). The check is a peer comparison: flag any watched file whose last write is ≥48h old while a sibling wrote within 24h (`stat -f '%m %N' ~/.claude/analytics/*.jsonl`). Nothing runs it for you: the SessionStart hook that did was removed because its warning went to async stderr, which no one sees.
>
> A flagged writer means the write path was dropped from dispatch, so check **both** surfaces — `src/hooks/hooks.json` AND the entries map (`src/hooks/src/entries/*.ts`). A hook present in one but not the other is registered-looking and silently dead: the #959 failure class. the analytics telemetry check (`skills/analytics/references/telemetry-inspect/guide.md`) gives the per-file deep dive, covering the field-level defects this structural check cannot see: constant fields and phantom rows, the two classes fixed in #3034 and #3035 (both closed 2026-07-20). Cite them as prior art, not as open work.
>
> *(Category numbering in this file is inconsistent between the Overview list above and these tables — the Overview numbers 4 as Hook Health, the tables number 4 as Memory. This check belongs to System Health regardless of which numbering a reader follows.)*

### Categories 6-9: Infrastructure

| Category | What It Checks |
|----------|---------------|
| **6. Permission Rules** | Unreachable rules detection |
| **7. Schema Compliance** | JSON files against schemas |
| **8. Coordination** | Multi-worktree lock health, stale locks, sparse paths config |
| **9. Context Budget** | Token usage against budget |

### Categories 10-16: Environment

| Category | What It Checks | Reference |
|----------|---------------|-----------|
| **10. CC Version** | Runtime version against minimum required | load `skills/doctor/references/version-compatibility.md` |
| **11. External Deps** | Optional tools (agent-browser, portless) | load `skills/doctor/rules/diagnostic-checks.md` |
| **12. MCP Status** | Enabled/disabled state, credential checks, **HIGH-tier `@latest` pinning warn** | load `skills/doctor/rules/mcp-status-checks.md` + `skills/doctor/references/mcp-pinning-check.md` |
| **13. Plugin Validate** | Official CC frontmatter + hooks.json validation (CC >= 2.1.77) | load `skills/doctor/rules/diagnostic-checks.md` |
| **14. Effort/Model** | `xhigh` effort configured on a model that provably cannot run it (see below). Defaults to silence | inline |
| **15. Sandbox Posture** | CC Bash-sandbox on/off across all four settings scopes + `/sandbox` nudge (opt-in, Bash-only; info-level). **15b**: bounded read-only query of the macOS unified log for recent `Sandbox` deny events via `<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-sandbox-violations.sh` (warn-level; fail-closed when the log query itself is denied; explicit skip off macOS) | load `skills/doctor/references/sandbox-posture.md` |
| **16. Operator Settings Posture** | Controls a plugin bundle **cannot** carry, so they exist only if the operator wrote them: credential-read `permissions.deny` rules, the `sandbox` block incl. `network.deniedDomains` (no ork hook guards uploads or plain GETs), and `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` (Claude Code needs it for agent teams). Since CC 2.1.257 it also reports `permissions.blockReadsOutsideWorkingDirectories` and warns when it is true without `~/.claude` in `additionalDirectories` (the reads ork skills make outside the project would be refused, not prompted). Since #3877 it also names a project-scope `sandbox.enabled: false` that overrides a user-scope `true` (`sandbox_override`, project file:line and user file:line; the project file wins and Bash runs unsandboxed). Since CC 2.1.299 to 2.1.305 it also reports unattended-lane posture under `unattended`: an `idleCompaction: false` scope (warned) and, with `CLAUDE_CODE_RETRY_WATCHDOG` on, each missing watchdog cap (offered). Since #3835 the audit is a script: `bash <ORK_PLUGIN_DIR>/skills/doctor/scripts/check-operator-permissions.sh <project_dir> --json` (exit 0 all payload rules enforced, 1 missing with the remedy, 2 could-not-observe); the remedy is setup phase 3.6, consent-gated. Warn-level; prints the JSON to paste | load `skills/doctor/references/settings-posture.md` |

> **Deny rules (category 16):** Run `python3 "<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-denials.py"` without a transcript. Warn when a wildcard precedes a short word or prefix that may also match message prose. This is a heuristic. Preserve the rules and check the denial record before attributing a refusal.

> **Update leftovers (sub-check of Environment, #5683):** after an update, `bash <ORK_PLUGIN_DIR>/skills/doctor/scripts/check-update-leftovers.sh` lists what stayed behind, read only: `ORK_*` keys in the user settings `env` block that the current version no longer mentions (`DEAD-ENV`), older cached ork versions with sizes (`OLD-VERSION`, marked HELD when a running process names the folder), and `~/.claude/rules/antipatterns.md` (`STALE-RULE`: older versions wrote it, none does since #5646). It removes nothing; offer the list as "safe to remove" and say a version not marked HELD can still be in use by a session the check cannot see. Exit 0 clean, 1 findings, 2 could not observe.

> **Orphaned processes (sub-check of Environment, #3198):** `bash <ORK_PLUGIN_DIR>/skills/doctor/scripts/check-orphan-processes.sh --mcp-json .mcp.json` counts live `claude` sessions (`--session-id` or `--resume`) and MCP server processes, compares them with declared servers times sessions, flags a ratio above 1.5 (`LEAK`), and lists `RECLAIMABLE` MCP-family processes whose parent is init, older than 30 minutes, with under 5 s of CPU. It targets a process family by one shared pattern, never age plus idleness alone, never lists a claude session, and kills nothing: report the lines and let the operator end them. Exit 0 clean, 1 findings, 2 could not observe.

> **Why Check 16 exists at all:** `plugins-reference.md:858` says "Only the `agent` and `subagentStatusLine` keys are currently supported" in a plugin's bundled `settings.json`. Everything else ork used to declare there was inert, so the protection it looked like it shipped was never in force. Check 16 is the replacement: detect the gap in a scope CC really reads, then hand the operator the exact JSON. The setup skill configure mode (`skills/setup/references/configure/guide.md`), section *Operator-Scope Settings*, carries the paste-ready blocks, staged loose-then-strict per #3424; the full JSON is in `../setup/references/configure/references/operator-scope-settings.md`.

### Category 14: Effort/Model Compatibility (CC 2.1.111+)

CC 2.1.111 added the `xhigh` effort tier. **The only reason this category exists is the silence**: a model that does not implement `xhigh` degrades the request to `high` with no error, no warning, and no log line, so the extra deepening pass the affected skills document is lost without any visible signal. If CC ever surfaces the downgrade itself, delete this category.

The check is **capability-shaped, not model-name-shaped**. Never hardcode "the current frontier model" here: that guarantees a false failure the day the next one ships, and it prescribes a downgrade to a superseded model.

**Do not route this through `src/hooks/src/lib/models.vocab.json`.** That file is the model-id/pricing vocabulary and carries no effort or capability fields at all, so keying off it would leave the check permanently, accidentally dead rather than deliberately quiet.

**Detection (warn only on positive proof):**

1. Resolve the configured effort, in order: `.claude/settings.json` → `effort`, then `$ORCHESTKIT_EFFORT` (if the user set it; no hook does), then any `.claude/chain/*.json` entry that explicitly set `effort: xhigh`. No `xhigh` anywhere means pass, no output.
2. Resolve the active model id.
3. Warn **only** when that model id matches a prefix in doctor's local `XHIGH_UNSUPPORTED_PREFIXES` table below. Every other outcome (model absent from the table, model id unresolvable, settings file missing) is a pass. A check that cannot prove a problem stays quiet.

```python
# Doctor-local capability table. Deliberately a DENY-list, not an allow-list:
# a model absent from this table is assumed to support xhigh and emits nothing.
# Add an entry only from an OBSERVED silent degrade, citing the CC version it was
# seen on. Never add one by inferring from a model being new, old, or cheap.
XHIGH_UNSUPPORTED_PREFIXES = [
    # prefix        evidence
    "claude-3-",  # the whole Claude 3 line predates CC 2.1.111, which introduced the tier
]
```

An empty or short table is the correct resting state. Silence here means "doctor has no proof of a problem", which is a true statement, whereas a name-matched failure against an unrecognized model is a false one.

**Warning format** (no model name is hardcoded, both sides are read at runtime):
```
WARNING: effort is set to `xhigh`, but <model-id> matches XHIGH_UNSUPPORTED_PREFIXES.
  Configured effort: xhigh (source: <settings.json | $ORCHESTKIT_EFFORT | chain>)
  Impact: the run degrades to `high` with no error and no log line, so the extra
          deepening pass is lost with nothing to notice it by.
  Fix: run this on a model that implements `xhigh`, or set effort to `high` so the
       config matches what actually executes.
```

**Exit code**: Non-zero in `--json` mode only when the warning actually fires; soft warning in interactive mode. A silent pass is exit 0.

## Report Format

Every category reports an explicit **pass / warn / fail** status, and every warn or fail comes with **specific fix steps** for that failure type (the exact command to run, file to edit, or config to change) — doctor diagnoses AND prescribes, it never just lists problems.

> Load `Read("skills/doctor/references/report-format.md")` for ASCII report templates, JSON CI output schema, and exit codes.

## Interpreting Results & Troubleshooting

> Load `Read("skills/doctor/references/remediation-guide.md")` for the full results interpretation table and troubleshooting steps for common failures (skills validation, build sync, memory).

> **Bisect with `--safe-mode` (CC 2.1.169+):** when doctor findings don't explain a misbehaving session, restart with `claude --safe-mode` (or `CLAUDE_CODE_SAFE_MODE=1`) — it disables ALL customizations (CLAUDE.md, plugins incl. ork, skills, hooks, MCP). If the problem disappears, it's a customization; re-enable halves to isolate. If it persists, it's CC itself — file upstream.

> **Host load vs session load (macOS):** when doctor findings say the session is healthy but the machine is slow, do not diagnose from `memory_pressure`'s "System-wide memory free percentage": it once read 84% free while 59 of 64 GB was in use and swap stood at 6.9 of 8 GB, and the first culprit named from that number was wrong (the real load was a test suite in another project). Read the evidence before naming anything: `sysctl vm.swapusage` for swap, `vm_stat` for the memory split, and a process view sorted by memory use (e.g. `ps aux | sort -nrk 4 | head`) for who is actually consuming memory.

### After you fix an issue

> **CC 2.1.69+**: Run `/reload-plugins` to activate plugin changes in the current session without restarting.
>
> **CC 2.1.116+**: `/reload-plugins` and background plugin auto-update now **auto-install missing plugin dependencies** from marketplaces you've already added. If `ork:doctor` flagged a plugin-load failure due to a missing dep, `/reload-plugins` resolves it in place — no manual `plugin install` step needed.
>
> **CC 2.1.152+**: For non-plugin **skills** in a skill directory (`~/.claude/skills/` or `.claude/skills/`), run `/reload-skills` to re-scan without restarting — the skill analogue of `/reload-plugins`.
>
> **CC 2.1.268+**: `/plugin` install, enable and disable take effect when the menu closes, so `/reload-plugins` is no longer needed after them.
>
> **CC 2.1.339+**: Newly installed plugins load in an open session on their own, including ones installed by `claude plugin install` in another terminal or by a SessionStart hook. Run `/reload-plugins` after an install only on a host older than 2.1.339.

## Chain: Deeper Audit

> After a clean health report, audit the observability pipeline itself:
>
> ask for "the analytics telemetry check". `analytics` is not a slash command (`user-invocable: false`), so the model runs it with the `telemetry` argument.
>
> `doctor` validates structure (manifests, hooks, skills, agents); the telemetry check validates the *data plane* — every telemetry writer's row count, schema lock, growth trend, and orphaned analytics files that structural checks don't cover.

## Related Skills

- `ork:setup --configure` - Configure plugin settings
- `ork:analytics` (telemetry check) - Audit the telemetry/analytics pipeline after a clean structural check
- `security-scanning` - Comprehensive audits

## References

Load on demand with `Read("references/<file>")` or `Read("rules/<file>")`:
| File | Content |
|------|---------|
| `skills/doctor/rules/diagnostic-checks.md` | Bash commands and validation logic per category |
| `skills/doctor/rules/mcp-status-checks.md` | Credential validation and misconfiguration detection |
| `skills/doctor/references/plugin-scopes.md` | Which install record is selected when a plugin is installed more than once, and how marketplace auto-update is set (Check 0) |
| `<ORK_PLUGIN_DIR>/skills/doctor/scripts/check-agent-browser-version.sh` | Check 11: WARN when agent-browser on PATH is below `MIN_VERSION` (the one place the minimum lives), with the upgrade command (#5289) |
| `skills/doctor/references/remediation-guide.md` | Results interpretation and troubleshooting steps |
| `skills/doctor/references/health-check-outputs.md` | Sample output per category |
| `skills/doctor/references/skills-validation.md` | Skills frontmatter and structure checks |
| `skills/doctor/references/agents-validation.md` | Agents frontmatter and tool ref checks |
| `skills/doctor/references/hook-validation.md` | Hook registration and bundle checks |
| `skills/doctor/references/memory-health.md` | Memory system integrity checks |
| `skills/doctor/references/agent-memory-dir.md` | Per-agent agent-memory dir: orphans, staleness, 150-line warn, secrets |
| `skills/doctor/references/permission-rules.md` | Permission rule detection |
| `skills/doctor/references/skill-preapproval.md` | Skills whose `allowed-tools` pre-grant stops under managed `allowManagedPermissionRulesOnly` (CC 2.1.282, 2.1.284), detection and admin remedy |
| `skills/doctor/references/schema-validation.md` | JSON schema compliance |
| `skills/doctor/references/report-format.md` | ASCII report templates and JSON CI output |
| `skills/doctor/references/version-compatibility.md` | CC version and channel validation |
| `skills/doctor/references/mcp-pinning-check.md` | HIGH-tier MCP `@latest` warning logic + tier source-of-truth |
| `skills/doctor/references/sandbox-posture.md` | CC Bash-sandbox on/off detection + `/sandbox` nudge (Check 15) + unified-log violation query (15b) |
| `skills/doctor/references/settings-posture.md` | Operator-scope security posture: what a plugin bundle cannot carry, and how to detect it missing (Check 16) |
