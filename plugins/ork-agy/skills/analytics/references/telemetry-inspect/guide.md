
> Since the 2026-12-08 hook cut (11.0, #5665), the hook runner (from 13.0.0 in the optional ork-guards plugin) writes two telemetry files: `~/.claude/analytics/hook-timing.jsonl` and the per-session `.claude/memory/sessions/<session id>/events.jsonl`. No hook writes the agent, skill and session files below any more; read them as history.

# telemetry-inspect

One-shot health check for OrchestKit's telemetry pipeline. Reports writer activity, file sizes, schema lock coverage, orphan files, and growth warnings. Use when verifying the pipeline is flowing correctly or debugging a missing writer.

## When to use

- Before or after a risky hook refactor, to prove telemetry still writes as expected
- Weekly health check on a long-running project
- When `analytics` output looks suspicious — inspect the underlying data first
- When adding a new telemetry file and wanting to confirm it's picked up
- Auditing which files are schema-locked vs. drift-vulnerable

## What it checks

1. **Writer activity** — for each registered telemetry file, recent write count (from mtime scan) and last-write delta
2. **File health** — size (warn at 256 KB, critical at 1 MB), line count, mtime
3. **Schema lock status**: which files had validators in `lib/telemetry-schemas.ts`, which 11.0 removed (#5665). The 7 locked paths are listed in `references/telemetry-inventory.md`
4. **Orphan detection** — files on disk under `.claude/{telemetry,logs,state,feedback}/` that aren't in the registry (possible stale writer or new file needing schema), plus inventory rows whose writer hook no longer exists in `src/hooks/src/` (dead writer → orphan)
5. **Growth trend** — bytes per hour since session start (fire alert if > 100 KB/hr)
6. **Coordination layer (M168), history only**: row counts left in `sessions.db` (sessions marked running, locks, worktree links, skill invocations) and the batched write counters in `coordination-metrics.jsonl`. Nothing has written either since 11.0
7. **Runtime fired-census** — which hooks actually *fired*, from the per-invocation records `run-hook.mjs` writes to `~/.claude/analytics/hook-timing.jsonl`. Checks 1–4 answer "is the file being written?"; this answers "is the *writer* running at all?" — the upstream question. A hook can be wired and reachable (the closure gate proves that statically) and still never fire: #2886 shipped exactly that with 12 green tests.

## Usage

```bash
analytics telemetry
analytics telemetry --session sess-abc123
analytics telemetry --json
```

Default mode: terminal-friendly ASCII report. `--json` emits a structured result suitable for piping into another tool or uploading.

## Output shape (ASCII mode)

```
Telemetry Health — 2026-07-09 11:50
────────────────────────────────────

Schema-locked files (7)
  .claude/telemetry/pre-compact-decisions.jsonl  ◆ 3 lines  1.1 KB  ✓ healthy
  .claude/telemetry/image-responses.jsonl        ◆ 0 lines  —       ✗ no writes
  .claude/logs/decisions.jsonl                   ◆ 0 lines  —       ✗ no writes
  .claude/logs/subagent-spawns.jsonl             ◆ 6 lines  3 KB    ✓ healthy
  .claude/state/edit-history.jsonl               ◆ 94 lines 412 KB  ⚠ rotate
  .claude/logs/skill-channels.jsonl              ◆ 12 lines 4 KB    ✓ healthy

Unlocked telemetry files (14)
  .claude/feedback/changelog-decisions.json      ○ 4 KB    ✗ no schema
  .claude/feedback/learned-patterns.json         ○ 8 KB    ✗ no schema
  (...14 more...)

Orphan files (1)
  .claude/feedback/skill-usage.json  — delisted, writer unwired since #959

Runtime fired-census (7d window)
  ALIVE  59   IDLE 3   NEVER 83   UNOBSERVABLE 54
  tree 8.75.0 · installed 8.73.0/8.74.0  <-- SKEW: NEVER is not a verdict
  never-fired writers (the ones that matter here):
    <event>/<hook-name>           [PostToolUse]   0 fires, ever

Summary
  Pipeline health:  GREEN  (21/21 expected writers active)
  Schema coverage:  7/21 (33%)
  Largest file:     edit-history.jsonl (412 KB)
  Hotspot:          edit-history.jsonl  +40 KB/hr
```

## Implementation plan (for an agent/LLM running this skill)

1. **List known files**: take the 7 schema-locked paths and the unlocked paths from the skill-local `references/telemetry-inventory.md`. `lib/telemetry-schemas.ts`, which held the `SCHEMA_LOCKED` list, was removed in 11.0 (#5665).
2. **Cross-check inventory writers against the registry closure** — never trust the inventory blindly:
   - Run `node src/hooks/scripts/validate-registry.mjs` (from the OrchestKit repo root; skip gracefully if not in the OrchestKit repo) and confirm it passes.
   - For every writer named in the inventory, verify the source file exists: `test -f src/hooks/src/<writer>.ts`.
   - Any inventory writer that is NOT a live `src/hooks/src/` file is **ORPHANED — report 🔴**, never "expected-but-empty". Its file(s) on disk are orphans regardless of freshness, and the inventory row is stale (flag it for removal).
3. **For each file**:
   - Use `Glob` to resolve `.claude/state/ork-metrics-*.json` pattern → may be multiple
   - Use `Read` with `limit: 10` to see shape and `Bash wc -l` for line count
   - Use `Bash stat` for mtime + size
4. **Classify health**:
   - size > 1 MB → critical
   - size > 256 KB → warn
   - mtime > 7 days → "no recent writes"
   - line count 0 → "no writes"
5. **Orphan scan** — `Bash find .claude/{telemetry,logs,state,feedback} -type f` cross-check against registered paths. Any on-disk files not in inventory → orphan. Merge in dead-writer orphans from step 2.
6. **Runtime fired-census** — steps 1–5 ask "is the file being written?". This asks the upstream question: "does the writer hook run at all?"
   - Run `node src/hooks/scripts/fired-census.mjs --json` (OrchestKit repo only; skip gracefully elsewhere — it exits 0 and prints an absent-census notice if `~/.claude/analytics/hook-timing.jsonl` doesn't exist yet).
   - Report the class counts (`totals`), and the `versions.skewed` line **verbatim when true** — the census is written by the INSTALLED plugin across ALL projects, while the closure comes from this tree, so `NEVER` on a hook newer than the installed build is expected, not a finding.
   - Cross-reference: for every inventory writer from step 2 that is a live file, look up its census row. A writer that is `ALIVE` but whose file has 0 lines is a **real defect** (it runs and produces nothing). A writer that is `NEVER` is the #2886 class — surface it, but as advisory.
   - **Never** call a hook dead from `NEVER` alone. `UNOBSERVABLE` rows (dispatcher children) *cannot* appear by construction, and rare events (`WorktreeRemove`, `PreCompact`) look identical to a broken guard from here. Read the guard before concluding.
7. **Render report** — ASCII table by default, JSON if `--json` argument passed.

Core logic is deterministic + read-only. Do NOT write to any telemetry file — this skill is an observer.

## Coordination layer (M168 #1915)

The SQLite coordination layer lives **outside `.claude/`**, at `~/.local/state/orchestkit/`:

> Since 11.0 (#5665) no hook writes these files: the session registrar, finalizer, heartbeat and skill tracker were removed. Their last rows date from your 11.0 upgrade; read them as history, not live state.

| Source | What it tells you |
|--------|-------------------|
| `sessions.db` | session / lock / worktree state as of your 11.0 upgrade (SQLite) |
| `events.jsonl` | coordination events written before 11.0 (goal_converged, chain_stale, …) |
| `coordination-metrics.jsonl` | `sessions.db` write counters from before 11.0 (#1915) |

**Row counts (history):** run the skill's script. It never opens `sessions.db` itself: it copies the file and its `-wal` into a private temporary directory, opens the copy (so rows still held in the WAL are counted), and deletes the directory, so nothing next to the original is created or changed. It prints one plain line for a missing or empty file, a missing `sqlite3`, a failed copy, or a missing table. The counts are what was written before 11.0, not current activity:

```bash
bash "${CLAUDE_SKILL_DIR}/scripts/coordination-history.sh"   # optional argument: another sessions.db path
```

Do not query `sessions.db` with your own `sqlite3` command: a plain open of a missing path creates an empty database, a `mode=ro` open of a WAL-mode file can create `-wal` and `-shm` files or fail depending on the SQLite build, and an `immutable=1` open skips committed rows that are still in the WAL.

**Write history:** `coordination-metrics.jsonl` holds append-only `{ts, metric, count}` lines from `lib/metrics-emitter.ts`, which 11.0 removed. It counted writes in memory and appended one line per metric per flush, so a line can stand for several writes; with `ORK_DISABLE_COORDINATION_METRICS=1` it wrote nothing. Sum the `count` field, not the lines, and read a missing or short file as "not recorded", not as "idle":

```bash
M="$HOME/.local/state/orchestkit/coordination-metrics.jsonl"
[ -f "$M" ] && jq -s '[.[] | select(.metric == "sessions_db_write") | .count] | add // 0' "$M"
```

Degrade gracefully: if `sqlite3` is absent or the DB / metrics file doesn't exist, report **"no coordination history"**, and never error. Like the rest of this skill, these are **read-only** observations.

## Upstream OTel metric notes

When inspecting Claude Code's own OTel metrics (downstream of this skill — `claude_code.*` in your collector):

- **CC 2.1.129+**: `claude_code.pull_request.count` now also counts PRs/MRs filed via MCP tools (e.g., GitHub MCP `create_pull_request`), not just shell commands run through the Bash tool. Dashboards built before 2.1.129 will see a step-function increase at the cutover, annotate, don't alert.
- **CC 2.1.161+**: `OTEL_RESOURCE_ATTRIBUTES` values are now attached as labels on all metric datapoints, enabling dimensional slicing (team, repo, environment). Existing dashboards keep working; new dashboards should use label selectors to segment usage.
- **CC 2.1.145+**: `claude_code.tool` OTEL spans carry `agent_id` + `parent_agent_id`, and background subagent spans nest under the dispatching Agent tool span. Build the trace tree by querying on `parent_agent_id` — enables per-skill fan-out timing and cost attribution for multi-agent skills (`brainstorm`, `explore`, `implement`); no schema change needed.
- **CC 2.1.174+**: `/usage` exposes CC-native per-component attribution — cache misses, long context, subagents, and per-skill/agent/plugin/MCP cost breakdowns over 24h/7d (surfaced first in the VSCode Account & usage dialog). Treat it as a cross-check source in the health report: if ork telemetry shows a skill/agent active but CC attribution shows zero usage for it (or vice versa), flag the divergence as a possible missing writer or stale install rather than trusting either side alone.
- **CC 2.1.202+**: telemetry from workflow-spawned agents (a `/workflows` run) carries `workflow.run_id` + `workflow.name` attributes, so a whole workflow run is reconstructable from OTel: group all agent events on `workflow.run_id` to rebuild one run's fan-out, and slice by `workflow.name`. See `../otel-fields.md` ("From 2.1.202") for the field table; filter `select(.["workflow.run_id"] != null)` first, since ordinary session events lack these attributes.

## Related

- `references/telemetry-inventory.md`: the list of telemetry files and their writers, including the schema-locked paths that `lib/telemetry-schemas.ts` held until 11.0 removed it
- `analytics` — aggregates data across sessions (different use case)
- M121 "Observability Consolidation" milestone
