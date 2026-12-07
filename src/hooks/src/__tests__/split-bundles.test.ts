/**
 * Tests for split bundle entry points
 * Verifies that each event-based bundle exports the correct hooks
 */

import { describe, test, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestContext } from './fixtures/test-context.js';

// Import all entry points
import * as permissionBundle from '../entries/permission.js';
import * as pretoolBundle from '../entries/pretool.js';
import * as posttoolBundle from '../entries/posttool.js';
import * as promptBundle from '../entries/prompt.js';
import * as lifecycleBundle from '../entries/lifecycle.js';
import * as stopBundle from '../entries/stop.js';
import * as subagentBundle from '../entries/subagent.js';
import * as notificationBundle from '../entries/notification.js';
import * as skillBundle from '../entries/skill.js';

// =============================================================================
// Entry Point Structure Tests
// =============================================================================

describe('Split Bundle Entry Points', () => {
  describe('permission bundle', () => {
    test('exports hooks registry', () => {
      expect(permissionBundle.hooks).toBeDefined();
      expect(typeof permissionBundle.hooks).toBe('object');
    });

    test('hooks registry contains permission hooks', () => {
      const hookNames = Object.keys(permissionBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('permission/') || name.startsWith('permission-denied/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(permissionBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('pretool bundle', () => {
    test('exports hooks registry', () => {
      expect(pretoolBundle.hooks).toBeDefined();
      expect(typeof pretoolBundle.hooks).toBe('object');
    });

    test('hooks registry contains pretool hooks', () => {
      const hookNames = Object.keys(pretoolBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('pretool/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(pretoolBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('posttool bundle', () => {
    test('exports hooks registry', () => {
      expect(posttoolBundle.hooks).toBeDefined();
      expect(typeof posttoolBundle.hooks).toBe('object');
    });

    test('hooks registry contains posttool hooks', () => {
      const hookNames = Object.keys(posttoolBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('posttool/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(posttoolBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('prompt bundle', () => {
    test('exports hooks registry', () => {
      expect(promptBundle.hooks).toBeDefined();
      expect(typeof promptBundle.hooks).toBe('object');
    });

    test('hooks registry contains prompt hooks', () => {
      const hookNames = Object.keys(promptBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('prompt/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(promptBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('lifecycle bundle', () => {
    test('exports hooks registry', () => {
      expect(lifecycleBundle.hooks).toBeDefined();
      expect(typeof lifecycleBundle.hooks).toBe('object');
    });

    test('hooks registry contains lifecycle hooks', () => {
      const hookNames = Object.keys(lifecycleBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      // Lifecycle bundle includes lifecycle/* plus related event hooks (teammate-idle, task-completed)
      const validPrefixes = ['lifecycle/', 'teammate-idle/', 'task-created/', 'task-completed/', 'worktree/', 'config-change/', 'instructions-loaded/', 'elicitation/'];
      expect(hookNames.every(name => validPrefixes.some(p => name.startsWith(p)))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(lifecycleBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('stop bundle', () => {
    test('exports hooks registry', () => {
      expect(stopBundle.hooks).toBeDefined();
      expect(typeof stopBundle.hooks).toBe('object');
    });

    test('hooks registry contains stop hooks', () => {
      const hookNames = Object.keys(stopBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('stop/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(stopBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('subagent bundle', () => {
    test('exports hooks registry', () => {
      expect(subagentBundle.hooks).toBeDefined();
      expect(typeof subagentBundle.hooks).toBe('object');
    });

    test('hooks registry contains subagent hooks', () => {
      const hookNames = Object.keys(subagentBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name =>
        name.startsWith('subagent-start/') || name.startsWith('subagent-stop/')
      )).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(subagentBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('notification bundle', () => {
    test('exports hooks registry', () => {
      expect(notificationBundle.hooks).toBeDefined();
      expect(typeof notificationBundle.hooks).toBe('object');
    });

    test('hooks registry contains notification hooks', () => {
      const hookNames = Object.keys(notificationBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('notification/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(notificationBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('skill bundle', () => {
    test('exports hooks registry', () => {
      expect(skillBundle.hooks).toBeDefined();
      expect(typeof skillBundle.hooks).toBe('object');
    });

    test('hooks registry contains skill hooks', () => {
      const hookNames = Object.keys(skillBundle.hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      expect(hookNames.every(name => name.startsWith('skill/'))).toBe(true);
    });

    test('all hooks are functions', () => {
      Object.values(skillBundle.hooks).forEach(hook => {
        expect(typeof hook).toBe('function');
      });
    });
  });

  describe('agent bundle', () => {
    test('is gone: the entry file does not exist (removed 2026-12-06)', () => {
      // The bundle registered no hooks after agent/security-command-audit was
      // deleted. A new agent/* hook needs the entry file, the esbuild entry and
      // the run-hook.mjs prefix back, plus a hooks.json entry (the #959 pair).
      const entry = fileURLToPath(new URL('../entries/agent.ts', import.meta.url));
      expect(existsSync(entry)).toBe(false);
    });
  });
});

// =============================================================================
// Cross-Bundle Consistency Tests
// =============================================================================

describe('Cross-Bundle Consistency', () => {
  test('no hook name collisions across bundles', () => {
    const allHookNames = new Set<string>();
    const bundles = [
      permissionBundle.hooks,
      pretoolBundle.hooks,
      posttoolBundle.hooks,
      promptBundle.hooks,
      lifecycleBundle.hooks,
      stopBundle.hooks,
      subagentBundle.hooks,
      notificationBundle.hooks,
      skillBundle.hooks,
    ];

    bundles.forEach(bundle => {
      Object.keys(bundle).forEach(hookName => {
        expect(allHookNames.has(hookName)).toBe(false);
        allHookNames.add(hookName);
      });
    });
  });

  test('total hook count matches expected', () => {
    const bundles = [
      permissionBundle.hooks,
      pretoolBundle.hooks,
      posttoolBundle.hooks,
      promptBundle.hooks,
      lifecycleBundle.hooks,
      stopBundle.hooks,
      subagentBundle.hooks,
      notificationBundle.hooks,
      skillBundle.hooks,
    ];

    const totalHooks = bundles.reduce((sum, bundle) => sum + Object.keys(bundle).length, 0);

    // Total TypeScript hook implementations across all bundles
    // Update this count when adding/removing hook implementations
    // 152 -> 157: added graph-queue-sync hook
    // 160 -> 162: Issue #245 added trackEvent export in session-tracker
    // 163 -> 165: v5.5.0 added pre-compact-saver and failure-handler
    // 165 -> 163: passive-index-migration removed agent-auto-suggest + agent-orchestrator
    // 163 -> 162: removed skill-resolver (Claude Code natively injects agent skills)
    // 162 -> 164: added prefill-guard (SessionStart) and model-cost-advisor (SubagentStart)
    // 164 -> 166: added progress-reporter (TeammateIdle) and completion-tracker (TaskCompleted)
    // 166 -> 164: removed sequential-thinking-auto (Opus 4.6 native adaptive thinking)
    // 164 -> 161: #361/#362 removed release-lock-on-commit, instance-heartbeat, coordination-heartbeat
    // 161 -> 165: Agent Teams Phase 2 — team-size-gate, team-member-start, team-synthesis-trigger, team-quality-gate
    // 165 -> 163: removed multi-instance-init + cleanup-instance (absorbed by unified-dispatcher)
    // 163 -> 158: #362 removed coordination-init, coordination-cleanup, multi-instance-lock, file-lock-release, multi-instance-cleanup
    // v7: removed 11 mem0/cloud memory hooks (graph-queue-sync, mem0-queue-sync,
    // mem0-pre-compaction-sync, mem0-context-retrieval, mem0-analytics-tracker,
    // mem0-webhook-handler, mem0-webhook-setup, mem0-backup-setup, mem0-cleanup,
    // mem0-analytics-dashboard, mem0-memory-inject)
    // Added stale-team-cleanup to lifecycle, stop has 24 hooks
    // 152 -> 155: issue-driven git workflow — commit-atomicity-checker, issue-reference-checker, issue-context-injector
    // 155 -> 156: sync with current bundle exports
    // 156 -> 158: added pretool/task/task-agent-advisor (#706) + teammate hooks
    // 158 -> 159: #780 CC 2.1.49 adoption — added config-change/security-auditor
    // 159 -> 161: #72 milestone — added subagent-start/unified-dispatcher + permission/unified-dispatcher
    // 161 -> 158: #684 — removed context-budget-monitor, posttool/skill-nudge, context-compressor
    // 158 -> 159: CC 2.1.50 — added worktree/worktree-lifecycle-logger to lifecycle bundle
    // 159 -> 160: added _resetCommandCacheForTesting export to notification bundle
    // 160 -> 159: removed pr-status-enricher from lifecycle bundle (dead code)
    // 159 -> 170: sync with actual bundle exports after v7 hook architecture redesign
    // 170 -> 169: removed context-pruning-advisor (dead code, #663)
    // 169 -> 166: #922 — removed 4 dead posttool entries (auto-lint, memory-bridge, coverage-predictor, readme-sync)
    // 166 -> 167: added missing lifecycle/session-end-reporter to entry file
    // 167 -> 165: removed auto-remember-continuity (stop) + session-context-loader (lifecycle)
    // 165 -> 166: added posttool/dirty-file-tracker (#928)
    // 166 -> 169: #939 — added session-handoff-generator, session-handoff-injector, release-notebook-trigger
    // 169 -> 170: CC 2.1.69 — added instructions-loaded/instructions-loaded-dispatcher
    // 170 -> 167: #960 — removed calibration-tracker (posttool), calibration-persist (stop), skill-nudge (prompt)
    // 167 -> 179: #969 — added 12 once:true context loaders (skill bundle)
    // 179 -> 176: #973 — removed satisfaction-detector (prompt), solution-detector (posttool), session-patterns (stop)
    // 176 -> 175: #980 — removed communicationStyleTracker from entries/prompt.ts (replaced by type:prompt hook)
    // 175 -> 171: memory cleanup — removed 5 dead hooks (memoryContext, memoryContextLoader, captureUserIntent, graphMemoryInject, agentMemoryStore), added session-summary
    // 170 -> 172: CC 2.1.71 — added task-commit-linker, task-progress-tracker to lifecycle bundle
    // 172 -> 171: #1063 — removed release-notebook-trigger from posttool bundle
    // 171 -> 175: CC 2.1.72 cache-opt — added 4 once:true standards loaders (implement, review, verify, brainstorm)
    // 176: #1007 — replaced session-end-reporter with usage-summary-reporter (net 0)
    // 176 -> 179: CC 2.1.76 — added post-compact-recovery (lifecycle), elicitation-guard + elicitation-result-logger (lifecycle)
    // 179 -> 180: stale-cache-cleanup (lifecycle)
    // 180 -> 181: #1106 — stop-failure-handler (CC 2.1.78 StopFailure event)
    // 181 -> 184: CC 2.1.84 — added creation-tracker, task-context-injector, task-progress-initializer (TaskCreated hooks)
    // 184 -> 185: CC 2.1.85 — added headless-responder (PreToolUse/AskUserQuestion)
    // 185 -> 186: #1191 — added fingerprint-saver (PostToolUse/expect)
    // 186 -> 191: CC 2.1.88 — PermissionDenied hooks (#1208-#1211)
    // 191 -> 195: CC 2.1.89 — mcp-output-transform (posttool), cwd-changed + file-changed (lifecycle), +1 posttool registry
    // 195 -> 194: Removed dead antipatternWarning from prompt bundle (#1145)
    // 194 -> 196: #1256 — webhookForwarder inlined in 8 more dispatchers (import adds to bundle export count)
    // 196 -> 197: v7.30.0: Stop dispatcher flattened — 9 individual async hooks replace 1 dispatcher (#1264)
    // 197 -> 194: v7.30.0: Deleted 3 dead hooks — gh-issue-creation-guide, license-compliance, pr-merge-gate (#1274)
    // 194 -> 196: v7.30.0: SessionStart+Notification+TeammateIdle+SubagentStop dispatchers flattened — +2 new lifecycle entries (stale-team-cleanup, type-error-indexer) (#1264)
    // 196 -> 198: v7.30.0: PostToolUse dispatcher flattened — per-matcher async entries + auto-lint sync (#1284)
    // 198 -> 199: v7.30.0: PostToolUse Agent — agent-task-auto-register
    // 199 -> 201: v7.41.1: watchdog (subagent-stop) + cron-guard (pretool)
    // 201 -> 202: v7.41.2: pre-compact-guard (lifecycle) — CC 2.1.105
    // 202 -> 207: v7.51.0 Usage-Driven Hardening bundle — stale-import-detector + edit-history-tracker (posttool/write), pre-commit-test-gate (pretool/bash dispatcher), subagent-scope-auditor (subagent-stop), thrash-detector (prompt)
    // 207 -> 209: v7.52.0 Usage-Driven Hardening completion — worktree-merge-verifier (pretool/bash dispatcher), metrics-bridge (posttool root)
    // 209 -> 210: v7.53.0 Claude Design Bet A — posttool/design-import/auto-verify (#1386)
    // 210 -> 211: v7.62.0 CC 2.1.116 follow-up — posttool/bash/gh-rate-limit-tracker (#1435)
    // 211 -> 213: M119 usage hygiene — lifecycle/pre-compact-task-done-prompt (#1469), posttool/context-crossing-warn (#1470)
    // 213 -> 214: M121 observability consolidation — posttool/metrics-dispatcher (#1489)
    // 214 -> 215: M119 #1476 — lifecycle/nudge-outcome-resolver (SessionStart resolver)
    // 215 -> 217: M125 Lane B — posttool/ui-change-detector + posttool/expect/snapshot-recorder
    // 217 -> 218: M126 #1543 Bundle C — posttool/secret-handler (CC 2.1.121 updatedToolOutput)
    // 218 -> 219: M130 #1487 — lifecycle/cc-version-check (SessionStart, async)
    // 219 -> 220: ASCII Design System — posttool/ascii-lint (PostToolUse Write|Edit, async)
    // 220 -> 223: M139 Bundle A — lifecycle/plugins-drift-snapshot,
    //              posttool/check-plugins-drift, subagent-start/agent-view-titler
    // 223 -> 226: M140 Bundle B (#1790, #1791) — prompt/goal-tracker (G3) +
    //              stop/goal-tracker (G3) + lifecycle/goal-budget-guard (G5).
    // 226 -> 227: M119 #1795 — ask-fallback-injector (M104 PR-A: moved from
    //              prompt/UserPromptSubmit → lifecycle/SessionStart async).
    // 227 -> 228: M119 PR-2 (#1794 follow-up) — prompt/worktree-advisory-consumer.
    // 228 -> 229: M119 #1815 — lifecycle/rules-size-check (SessionStart, async).
    // 229 -> 230: M104 PR-B — lifecycle/agentation-context exported as registry key
    //              (moved from internal use inside prompt/unified-dispatcher to
    //              a SessionStart entry).
    // 230 -> 231: M138 #1826 — lifecycle/cleanup-envelope-corruption (SessionStart,
    //              idempotent quarantine sweep for #1250-recurrence envelope leak).
    // 231 -> 232: M141 #1860 — lifecycle/hook-token-check (SessionStart, async,
    //              defense-in-depth for ORCHESTKIT_HOOK_TOKEN fail-silent class).
    // 232 -> 233: #1883 — pretool/tool-invocation-linter (PreToolUse, registry-driven
    //              advisor for known-bad invocations like Agent isolation:"worktree").
    // 233 -> 235: #1885 — posttool/bash/session-heartbeat-publisher (PostToolUse[Bash])
    //              + stop/session-heartbeat-finalizer (SessionEnd via dispatcher).
    //              Cross-session state bus at ~/.claude/state/orchestkit/<repo>/<sid>.json.
    // 235 -> 236: #1884 — lifecycle/sweep-stale-worktrees (SessionStart async).
    //              Reaps empty <repo>-* sibling dirs left behind by aborted
    //              `git worktree add` attempts (4 safety predicates,
    //              ORK_NO_STALE_SWEEP=1 opt-out).
    // 236 -> 239: M168 Phase 2 (#1912) — three new bundle handlers for SQLite
    //              Layer 1 session registry: lifecycle/session-registrar (SessionStart),
    //              lifecycle/session-finalizer (SessionEnd), posttool/heartbeat
    //              (PostToolUse). Replaces broken agent-watchdog (#1830) liveness.
    // 239 -> 241: M168 Phase 3 (#1913) — two new bundle handlers for Layer 3
    //              events.jsonl event-log.
    // 241 -> 242: visual-style lint extension — posttool/code-comment-glyph-warn.
    // 242 -> 245: M168 Phase 4 (#1914) — three new bundle handlers for Layer 4
    //              worktree advisory + per-session settings overrides:
    //              worktree/enter-registrar (WorktreeCreate), worktree/exit-finalizer
    //              (WorktreeRemove), pretool/settings-override-resolver (PreToolUse).
    // 245 -> 244: #2217 drift cleanup — removed stop/goal-convergence-emitter
    //              (Shadow of CC-native goal-current.json).
    // 244 -> 245: posttool/write/debt-marker-tracker — deferred-debt capture
    //             (PostToolUse Write/Edit advisory, counterpart to the YAGNI gate).
    // 245 -> 246: pretool/bash/network-egress-guard (#2533) — outbound network
    //             governance in the sync-bash blocking lane (DENY remote-exec,
    //             ASK exfil). Registered in HANDLERS so run-hook.mjs resolves it.
    // 246 -> 245: #2376 — removed orphaned subagent-start/subagent-context-stager
    //             (importable but never in hooks.json, so never dispatched; its
    //             unwritten depth registry was the issue's one real defect).
    // 245 -> 246: #2590 — added lifecycle/telemetry-dark-check (SessionStart) —
    //             warns when $ORCHESTKIT_HOOK_TOKEN is set but $ORCHESTKIT_HOOK_URL
    //             is unset and telemetry is accumulating (fail-silent closer).
    // 246 -> 247: #2475 — added instructions-loaded/session-rules-audit (SessionStart) —
    //             whole-set instruction handlers moved off the single-file
    //             InstructionsLoaded event (which had a fabricated files_loaded shape).
    // 247 -> 197: #2561 dead-hook triage — deleted the 46 grandfathered dead hooks
    //             (45 registry entries; communication-style-tracker was comment-only)
    //             plus 5 already-removed legacy unified-dispatchers (posttool,
    //             lifecycle, stop, notification, teammate-idle). Matches
    //             validate-registry.mjs reachable closure of 197.
    // 197 -> 200: P3-A3 — 3 observer-only hooks for never-listened CC 2.1.208
    //             events: prompt/prompt-expansion-observer (UserPromptExpansion),
    //             notification/message-display-observer (MessageDisplay),
    //             posttool/tool-batch-observer (PostToolBatch).
    // 200 -> 199: MessageDisplay observer reverted same-day (plugin validate rejects the key).
    // 199 -> 200: pretool/bash/display-lint — transcript de-clutter gate (brainstorm
    //             2026-07-16): denies >200-char 3+-stage compound one-liners with a
    //             write-a-script-file remedy; dispatched via sync-bash-dispatcher.
    // 199 -> 200: lifecycle/analytics-liveness-check — dead-writer peer
    // comparison at SessionStart (#3023; skill-usage.jsonl silent 4 months).
    // 200 -> 199: removed lifecycle/agentation-context — the agentation
    //             UI-annotation integration was dropped entirely.
    // 200 -> 201: pretool/task/workflow-agenttype-advisor — M170/#3126, nudges
    //             untyped Workflow() agent() stages toward the specialist
    //             catalog (workflow-internal spawns = largest generic bucket).
    // 201 -> 202: pretool/write-edit/context-file-budget-guard — retro-hardening
    //             mechanism 6. Projects post-write byte size of MEMORY.md /
    //             CLAUDE.md and ASKs over budget, before the write lands
    //             (the prior control was post-hoc CI only).
    // 202 -> 201: removed skill/release-state-loader from the entries map. Its
    //             only consumer, the release-checklist skill, was deleted as an
    //             unreachable orphan, leaving the hook registered but
    //             undispatchable (#959 dead-hook class, caught by
    //             validate-registry.mjs as a NEW DEAD HOOK).
    // 201 -> 202: pretool/read/credential-read-guard — denies Read against
    //             credential files (~/.aws/credentials, .env, id_rsa, .npmrc
    //             and peers). New PreToolUse[Read] entry in entries/pretool.ts.
    // 202 -> 199: #3315 — retired ork's worktree ownership. Removed
    //             worktree/worktree-provisioner, worktree/exit-finalizer and
    //             worktree/worktree-lifecycle-logger from the entries map. CC
    //             provisions natively again, which restores .worktreeinclude,
    //             worktree.baseRef, settings.local.json propagation,
    //             core.hooksPath, PR worktrees, locking and branch cleanup.
    // 199 -> 201: #3327 — wired the 2 CC events ork never listened on, both
    //             observer-only (never block, never modify):
    //             lifecycle/directory-added (DirectoryAdded, CC 2.1.219) and
    //             notification/message-display-observer (MessageDisplay, CC
    //             2.1.152). The MessageDisplay observer is the one reverted on
    //             2026-07-15 when `claude plugin validate` rejected the key;
    //             re-probed on CC 2.1.226 and the validator now accepts it
    //             (it still rejects genuinely unknown keys, so the check is
    //             live, not disabled).
    // 200 -> 199: #3352 — deleted the dead custom-pipeline mechanism.
    //             `prompt/pipeline-detector` (a legacy override-compat entry in
    //             entries/prompt.ts, never in hooks.json) is gone: its
    //             detection was starved by the Teams-yield gate on every call,
    //             0 detections since 2026-01-23. lib/multi-agent-coordinator.ts
    //             was deleted wholesale; it exported no bundle-registered hook.
    // 199 -> 193: #3461 — deleted six hooks that were registered in the entries
    //             maps but absent from hooks.json, so they were never invoked
    //             (the #959 class). pretool/bash/{changelog-generator,
    //             ci-simulation, conflict-predictor, pre-commit-simulation,
    //             version-sync} and skill/merge-readiness-checker. Their only
    //             apparent reachability was agent frontmatter, which CC ignores
    //             for plugin agents, so validate-registry.mjs had been counting
    //             an inert source as a dispatch path and masking them.
    // 193 -> 194: #3739 — added subagent-stop/empty-result-detector, which
    //             flags a subagent that completed while delivering no final
    //             assistant text. It is dispatched through
    //             sync-subagent-stop-dispatcher, so hooks.json registrations
    //             are unchanged and validate-counts.sh still reads 171; only
    //             the entries-map handler count moves. Both numbers are correct
    //             and they count different things.
    // 194 -> 196: #3789 (CC 2.1.251) — PreModelSwitch consent gate + PostModelSwitch telemetry (lifecycle/model-switch-consent, lifecycle/model-switch-telemetry)
    // 196 -> 197: #3727 — lifecycle/stray-playground-pages added
    // 184 -> 183: 2026-09-01 legacy-debris sweep (#3867 filing) — deleted the
    //             @deprecated no-op prompt/profile-injector map slot (no
    //             hooks.json entry ever existed; materializeProfileRules()
    //             from SessionStart is the live path and is unchanged).
    // 183 -> 182: #3353 — pretool/settings-override-resolver deleted with its
    //              settings_overrides table (0 rows ever, snapshot had no reader).
    // 182 -> 180: #4682 HOLD 6064156428: skill/pr-context-loader and
    //              skill/review-dimensions-loader deleted. review-pr was their
    //              only user; once it ran inline, the first loaded the checked-out
    //              branch's PR into a review of another PR, the second a second
    //              output contract.
    // 180 -> 181: #4675: skill/review-post-gate added (review-pr frontmatter
    //              PreToolUse(Bash) and Write|Edit|NotebookEdit: posting needs the user's --post).
    // 181 -> 180: #4683 skill/plan-context-loader deleted. visualize-plan was
    //              its only user, it never ran in that fork, and STEP 0's
    //              scripts/detect-plan-context.sh already reports the same.
    // 180 -> 179: #4693 skill/issue-context-loader deleted. fix-issue was its
    //              only user, and it read the issue number from the branch
    //              name, not the argument; the body fetches ISSUE_NUMBER.
    // 179 -> 180: #4297 pretool/task/route-observer, async Agent route
    //              observation moved out of the sync task dispatcher (#4692).
    // 180 -> 182: pretool/tool-dispatcher and posttool/tool-dispatcher, one
    //              process per event for the flagged hooks.json variant
    //              (scripts/unified-pretool-hooks.mjs); the shipped hooks.json
    //              names neither, so validate-counts.sh is unchanged.
    // 182 -> 183: pretool/bash/npm-ci-symlink-guard, a member of
    //              sync-bash-dispatcher (no hooks.json entry of its own, so
    //              validate-counts.sh is unchanged): denies npm ci through a
    //              symlinked node_modules, unguarded since #3841.
    // 183 -> 182: pretool/bash/default-timeout-setter retired. It wrote CC's
    //              own default timeout into every call that had none, and in
    //              auto mode that changed input voided the classifier review
    //              (no hooks.json entry of its own, validate-counts.sh unchanged).
    // 182 -> 181: #4694 - lifecycle/pre-compact-task-done-prompt retired.
    // 181 -> 179: 2026-12-05 hook audit - agent/security-command-audit and
    // pretool/task/unified-agent-safety-dispatcher deleted (the hook never ran).
    // 179 -> 160: hook cull PR 1 retired 21 hooks (19 had an entries-map row: the
    // other 2, frustration-detector and skill-channel-tracker, lived inside dispatchers).
    // 160 -> 158: lean cut, subagent-start/context-gate and subagent-stop/output-validator
    // removed (both were dispatcher members whose verdict never reached Claude Code).
    // 158 to 150: lean cut group 2a removed the Setup chain (7 hooks) and lifecycle/dependency-version-check.
    // 150 to 147: lean cut group 2c removed auto-spawn-quality, multi-claude-verifier and issue-context-injector.
    // 147 to 145: lean cut group 2d removed the task-progress pair.
    // 145 to 139: lean cut group 2e removed analytics-consent-check, analytics-liveness-check, hook-token-check,
    // model-switch-telemetry, prefill-guard and elicitation-result-logger.
    // 139 to 133: lean cut group 2f removed chain-staleness-checker, snapshot-recorder, architecture-change-detector,
    // error-pattern-warner, worktree-advisory-consumer and redact-secrets.
    // 133 to 129: lean cut merges: notification/desktop and sound into notify, denial-logger and
    // denial-notification into denial-recorder, unified-quality-dispatcher into sync-write-edit-dispatcher,
    // and lifecycle/session-finalizer into sync-session-end-dispatcher.
    // 129 to 126: lean cut round 3: lifecycle/file-changed, team-quality-gate and team-synthesis-trigger.
    expect(totalHooks).toBe(126);
  });
});

// =============================================================================
// Hook Execution Tests
// =============================================================================

describe('Hook Execution Smoke Tests', () => {
  const baseInput = {
    tool_name: 'Test',
    session_id: 'test-session',
    tool_input: {},
  };
  const ctx = createTestContext();

  test('permission hooks return valid HookResult', async () => {
    const resultOrPromise = permissionBundle.hooks['permission/auto-approve-safe-bash']({
      ...baseInput,
      tool_name: 'Bash',
      tool_input: { command: 'git status' },
    }, ctx);

    const result = await Promise.resolve(resultOrPromise);
    expect(result).toHaveProperty('continue');
    expect(typeof result.continue).toBe('boolean');
  });

  test('pretool hooks return valid HookResult', async () => {
    const resultOrPromise = pretoolBundle.hooks['pretool/bash/network-egress-guard']({
      ...baseInput,
      tool_name: 'Bash',
      tool_input: { command: 'git status' },
    }, ctx);

    const result = await Promise.resolve(resultOrPromise);
    expect(result).toHaveProperty('continue');
    expect(typeof result.continue).toBe('boolean');
  });

  test('lifecycle hooks return valid HookResult', async () => {
    const hookName = Object.keys(lifecycleBundle.hooks)[0];
    const resultOrPromise = lifecycleBundle.hooks[hookName](baseInput, ctx);

    const result = await Promise.resolve(resultOrPromise);
    expect(result).toHaveProperty('continue');
    expect(typeof result.continue).toBe('boolean');
  });

  test('stop hooks return valid HookResult', async () => {
    const hookName = Object.keys(stopBundle.hooks)[0];
    const resultOrPromise = stopBundle.hooks[hookName](baseInput, ctx);

    const result = await Promise.resolve(resultOrPromise);
    expect(result).toHaveProperty('continue');
    expect(typeof result.continue).toBe('boolean');
  });
});
