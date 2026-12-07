/**
 * Async Hooks Registry Tests
 * Tests for verifying async hook configuration in hooks.json
 *
 * @see https://docs.anthropic.com/en/docs/claude-code/hooks
 */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { commandPath } from '../_helpers/hook-entry.js';

interface Hook {
  type: string;
  command?: string;
  args?: string[];
  prompt?: string;
  async?: boolean;
  timeout?: number;
  once?: boolean;
}

interface HookGroup {
  matcher?: string;
  hooks: Hook[];
}

interface HooksConfig {
  description: string;
  hooks: Record<string, HookGroup[]>;
}

describe('Async Hooks Registry', () => {
  let hooksConfig: HooksConfig;

  beforeAll(() => {
    // Resolve hooks.json relative to this test file so it works regardless of cwd
    const hooksPath = path.resolve(__dirname, '..', '..', '..', 'hooks.json');
    const content = fs.readFileSync(hooksPath, 'utf-8');
    hooksConfig = JSON.parse(content);
  });

  describe('Native Async Hook Configuration (Issue #653)', () => {
    it('should have unified dispatchers using native async: true', () => {
      // Issue #653: Migrated from fire-and-forget spawn pattern (run-hook-silent.mjs)
      // to native CC async: true. Eliminates per-event process spawning entirely.
      // Fixes Windows console flashing (#644) and reduces overhead from ~50ms to ~0ms per event.
      // After #897 slimming: capture-user-intent, settings-reload, release-notebook-trigger removed
      // v7.30.0: SessionStart dispatcher flattened — 5 individual async hooks (#1264)
      // v7.30.0: Notification dispatcher flattened — 2 individual async hooks (#1264)
      // v7.30.0: SubagentStop dispatcher flattened — 2 individual async hooks (#1264)
      // v7.30.0: TeammateIdle dispatcher flattened — 3 individual async hooks (#1264)
      // v7.30.0: PostToolUse dispatcher flattened — per-matcher async entries + auto-lint sync (#1284)
      const expectedAsyncDispatchers = [
        { path: 'lifecycle/pattern-sync-pull', event: 'SessionStart' },
        { path: 'stop/handoff-writer', event: 'Stop' },
        { path: 'posttool/commit-nudge', event: 'PostToolUse' },
        { path: 'posttool/task/team-member-start', event: 'PostToolUse' },
        { path: 'posttool/expect/fingerprint-saver', event: 'PostToolUse' },
      ];

      const allHooks: Hook[] = [];
      for (const eventGroups of Object.values(hooksConfig.hooks)) {
        for (const group of eventGroups) {
          allHooks.push(...group.hooks);
        }
      }

      for (const { path: hookPath, event } of expectedAsyncDispatchers) {
        const hook = allHooks.find(h => commandPath(h).includes(hookPath));
        expect(hook, `Dispatcher ${hookPath} (${event}) should exist in hooks.json`).toBeDefined();
        expect(commandPath(hook), `Dispatcher ${hookPath} (${event}) should use run-hook.mjs (not silent)`).toContain('run-hook.mjs');
        expect(commandPath(hook), `Dispatcher ${hookPath} should NOT use run-hook-silent.mjs`).not.toContain('run-hook-silent.mjs');
        expect(hook?.async, `Dispatcher ${hookPath} (${event}) should have async: true`).toBe(true);
      }
    });

    it('should have the expected async hook count', () => {
      const allHooks: Hook[] = [];
      for (const eventGroups of Object.values(hooksConfig.hooks)) {
        for (const group of eventGroups) {
          allHooks.push(...group.hooks);
        }
      }

      const asyncHooks = allHooks.filter(h => h.async === true);
      // 8 -> 5: #897 slimming removed capture-user-intent, settings-reload, release-notebook-trigger
      // 5 -> 6: #978 — wired TeammateIdle dispatcher (async: true)
      // 6 -> 7: #1007 — added usage-summary-reporter (SessionEnd, async)
      // 7 -> 8: #1106 — added StopFailure handler (CC 2.1.78)
      // 8 -> 28: webhook-forwarder consolidated into all 20 standalone events (async: true)
      // 28 -> 29: #1256 — added webhook-forwarder to FileChanged
      // 29 -> 30: #1260 — added telemetry-sync on SessionEnd
      // 30 -> 44: v7.29.0 — decoupled forwarder to standalone async on all matcher groups
      // 44 -> 52: v7.30.0: Stop dispatcher flattened — 9 individual async hooks replace 1 dispatcher (#1264)
      // 107 -> 106: #3354 removed subagent-stop/handoff-preparer (0-reader handoff writes)
      // 52 -> 60: v7.30.0: SessionStart+Notification+TeammateIdle+SubagentStop dispatchers flattened — +8 individual async hooks (#1264)
      // 60 -> 66: v7.30.0: PostToolUse dispatcher flattened — per-matcher async entries + auto-lint sync (#1284)
      // 66 -> 68: v7.30.0: PostToolUse Agent matcher — agent-task-auto-register + webhook-forwarder
      // 68 -> 70: v7.41.1: watchdog (SubagentStop, async) + webhook-forwarder on CronCreate
      // 70 -> 74: v7.51.0 Usage-Driven Hardening — stale-import-detector, edit-history-tracker (posttool Write|Edit), subagent-scope-auditor (SubagentStop), thrash-detector (UserPromptSubmit)
      // 74 -> 75: v7.52.0 completion — metrics-bridge (async on catchall matcher)
      // 75 -> 76: v7.53.0 — posttool/design-import/auto-verify (Claude Design Bet A, #1386)
      // 76 -> 77: v7.62.0 — posttool/bash/gh-rate-limit-tracker (CC 2.1.116 follow-up, #1435)
      // 77 -> 75: M121 #1489 — metrics-dispatcher collapses webhook-forwarder+metrics-bridge on catchall
      //           from 2 async hooks.json entries into 1 sync dispatcher (context-crossing-warn
      //           was already sync; it's now inside the dispatcher too)
      // 75 -> 76: M119 #1476 — nudge-outcome-resolver added on SessionStart (async, 5s)
      // 76 -> 78: M125 Lane B — ui-change-detector (PostToolUse Write|Edit, async)
      //           + expect/snapshot-recorder (PostToolUse Skill, async)
      // 78 -> 79: M130 #1487 — lifecycle/cc-version-check (SessionStart, async)
      // 79 -> 80: ASCII Design System — posttool/ascii-lint (PostToolUse Write|Edit, async)
      // 80 -> 81: M139 #1782 — lifecycle/plugins-drift-snapshot (SessionStart, async).
      //           The companion posttool/check-plugins-drift is intentionally sync
      //           so its outputBlock can gate the next tool call; subagent-start/
      //           agent-view-titler (#1783) is also sync.
      // 81 -> 83: M140 Bundle B (#1790, #1791) — stop/goal-tracker (async) +
      //           lifecycle/goal-budget-guard (SessionEnd, async). The companion
      //           prompt/goal-tracker is SYNC (needs outputBlock before the prompt runs).
      // 83 -> 84: M119 #1815 — lifecycle/rules-size-check (SessionStart, async)
      // 84 -> 85: M104 PR-A — lifecycle/ask-fallback-injector moved from
      //           UserPromptSubmit (sync) to SessionStart (async, 5s).
      //           Reminder now pins to cached prompt prefix instead of
      //           re-injecting on every turn.
      // 85 -> 86: M104 PR-B — lifecycle/agentation-context moved from
      //           inside prompt/unified-dispatcher (UserPromptSubmit, runOnce)
      //           to SessionStart (async, 5s). .mcp.json is static for the
      //           session, so the reminder pins to the cached prompt prefix.
      // 86 -> 87: M138 #1826 — lifecycle/cleanup-envelope-corruption (SessionStart,
      //           async, 5s). Idempotent quarantine sweep of historical
      //           `{"continue":true,...}`-named entries from #1250 recurrence.
      // 87 -> 88: M141 #1860 — lifecycle/hook-token-check (SessionStart, async, 5s).
      //           Warns when $ORCHESTKIT_HOOK_TOKEN is unset but type:http hooks
      //           reference it; defense-in-depth with generator --write refusal.
      // 88 -> 89: #1885 — posttool/bash/session-heartbeat-publisher (PostToolUse[Bash],
      //           async, 5s) publishes cross-session state at
      //           ~/.claude/state/orchestkit/<repo>/<sid>.json on structural
      //           git/gh events.
      // 89 -> 90: #1884 — lifecycle/sweep-stale-worktrees (SessionStart, async, 5s)
      //           removes empty <repo>-* sibling dirs that block `git worktree add`.
      // 90 -> 93: M168 Phase 2 (#1912) — three new async hooks for the SQLite
      //           session registry (Layer 1 coordination):
      //           - lifecycle/session-registrar (SessionStart, async, 5s)
      //           - lifecycle/session-finalizer  (SessionEnd,   async, 5s)
      //           - posttool/heartbeat           (PostToolUse,  async, 3s)
      // 93 -> 95: M168 Phase 3 (#1913) — two new async hooks for the
      //           events.jsonl event-log (Layer 3 coordination):
      //           - posttool/chain-staleness-checker (PostToolUse, async, 3s)
      //           - stop/goal-convergence-emitter   (Stop,         async, 3s)
      // 95 -> 96: visual-style lint extension — posttool/code-comment-glyph-warn
      //           advisory hook (PostToolUse Edit/Write, async, 5s).
      // 96 -> 100: M168 Phase 4 (#1914) — three new async hooks for Layer 4
      //            worktree advisory + per-session settings overrides, plus
      //            one new webhook-forwarder entry on the new PreToolUse group:
      //            - worktree/enter-registrar           (WorktreeCreate, async, 5s)
      //            - worktree/exit-finalizer            (WorktreeRemove, async, 5s)
      //            - pretool/settings-override-resolver (PreToolUse,     async, 3s)
      //            - lifecycle/webhook-forwarder        (PreToolUse new group, async, 5s)
      // 99 -> 98: #2335 — worktree/enter-registrar (async) absorbed into the SYNC
      //           worktree/worktree-provisioner (CC's WorktreeCreate contract consumes
      //           the hook's stdout as the provisioned path — provisioning can't be async).
      // 98 -> 99: posttool/write/debt-marker-tracker (PostToolUse Write/Edit, async, 5s).
      // 99 -> 100: re-registered subagent-stop/unified-dispatcher (#1206 orphan fix).
      // 100 -> 102: #959-regression fix — restored PreToolUse Skill matcher:
      //             pretool/skill/skill-tracker + lifecycle/webhook-forwarder (both async).
      // 102 -> 103: #2590 — lifecycle/telemetry-dark-check (SessionStart, async 5s).
      // 103 -> 104: #2475 — instructions-loaded/session-rules-audit (SessionStart, async 5s).
      // 104 -> 107: P3-A3 — 3 async observer hooks (UserPromptExpansion, MessageDisplay, PostToolBatch).
      // 107 -> 106: MessageDisplay observer reverted same-day (claude plugin validate rejects the key).
      // 106 -> 105: removed lifecycle/agentation-context (SessionStart, async 5s) —
      //             the agentation UI-annotation integration was dropped entirely.
      // 106 -> 107: M170 #3126 — webhook-forwarder on the new PreToolUse[Workflow]
      //             matcher group (advisor itself is sync).
      // 107 -> 105: #3315 — ork stopped owning worktree provisioning. Dropped the
      //             whole WorktreeCreate block (its webhook-forwarder was async)
      //             and worktree/exit-finalizer from WorktreeRemove. CC's
      //             hasWorktreeCreateHook() flips on ANY registered hook, so the
      //             forwarder had to go too or CC would keep skipping its own
      //             provisioning with nothing left to provision.
      // 105 -> 107: #3327 — lifecycle/directory-added (DirectoryAdded) and
      //             notification/message-display-observer (MessageDisplay),
      //             both async 5s observer-only hooks.
      // 106 -> 109: #3789 (CC 2.1.251) — async PostModelSwitch telemetry + webhook forwarders on both new events; the PreModelSwitch consent gate is sync
      // 109 -> 110: #3727 — lifecycle/stray-playground-pages (SessionStart, async)
      // 110 -> 109: #3353 — pretool/settings-override-resolver deleted (table dropped in 005)
      // 109 -> 108: Jev pairing observes Skill selection synchronously.
      // 108 -> 110: #4297 route observation is async PreToolUse telemetry:
      //             pretool/skill/skill-tracker async again, plus the new
      //             pretool/task/route-observer (Agent, async 5s).
      // 110 -> 109: lifecycle/cc-version-check is sync now: an async hook's systemMessage reaches the model, not the person.
      // 109 to 108 (#4684): stop/goal-tracker is synchronous so its brake precedes the next tool call.
      // 108 -> 94: hook cull PR 1 retired 14 async hooks.
      // 84 to 82: lean cut round 3 removed the two async TeammateIdle text hooks.
      expect(asyncHooks.length, 'Should have exactly 82 async hooks').toBe(82);
      // 86 to 84: merges removed the notification/sound entry and the session-finalizer entry.
      // 90 to 86: lean cut removed redact-secrets (two entries), expect/snapshot-recorder and chain-staleness-checker.
      // 93 to 90: lean cut removed three async SessionStart or event hooks (analytics-liveness-check, hook-token-check, model-switch-telemetry; elicitation-result-logger was sync).
      // 94 to 93: lean cut removed the Setup webhook-forwarder entry with the Setup event.
    });

    it('should NOT have async: true for blocking hooks', () => {
      const blockingHookPaths = [
        // PreToolUse - security critical
        // PermissionRequest - must block
        'permission/auto-approve-safe-bash',
        'permission/auto-approve-project-writes',
      ];

      const preToolHooks: Hook[] = [];
      const permissionHooks: Hook[] = [];

      if (hooksConfig.hooks.PreToolUse) {
        for (const group of hooksConfig.hooks.PreToolUse) {
          preToolHooks.push(...group.hooks);
        }
      }
      if (hooksConfig.hooks.PermissionRequest) {
        for (const group of hooksConfig.hooks.PermissionRequest) {
          permissionHooks.push(...group.hooks);
        }
      }

      const allBlockingHooks = [...preToolHooks, ...permissionHooks];
      for (const hookPath of blockingHookPaths) {
        const hook = allBlockingHooks.find(h => commandPath(h).includes(hookPath));
        if (hook) {
          expect(hook.async, `Blocking hook ${hookPath} should NOT have async: true`).not.toBe(true);
        }
      }
    });

    it('should NOT use run-hook-silent.mjs or stop-fire-and-forget.mjs', () => {
      const allHooks: Hook[] = [];
      for (const eventGroups of Object.values(hooksConfig.hooks)) {
        for (const group of eventGroups) {
          allHooks.push(...group.hooks);
        }
      }

      const silentHooks = allHooks.filter(h => commandPath(h).includes('run-hook-silent.mjs'));
      expect(silentHooks.length, 'No hooks should use run-hook-silent.mjs (use async: true instead)').toBe(0);

      const stopFafHooks = allHooks.filter(h => commandPath(h).includes('stop-fire-and-forget.mjs'));
      expect(stopFafHooks.length, 'No hooks should use stop-fire-and-forget.mjs (use async: true instead)').toBe(0);
    });
  });

  describe('PostToolUse Matcher Safety', () => {
    const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'];

    it('should NOT use wildcard "*" matcher for any async PostToolUse entry', () => {
      const postToolGroups = hooksConfig.hooks.PostToolUse || [];
      for (const group of postToolGroups) {
        const hasAsyncHook = group.hooks.some(h => h.async === true);
        if (hasAsyncHook) {
          expect(group.matcher, 'Async PostToolUse group must not use wildcard matcher').not.toBe('*');
          expect(group.matcher, 'Async PostToolUse group must have an explicit matcher').toBeDefined();
        }
      }
    });

    it('should exclude read-only tools from async PostToolUse matchers', () => {
      const postToolGroups = hooksConfig.hooks.PostToolUse || [];
      for (const group of postToolGroups) {
        const hasAsyncHook = group.hooks.some(h => h.async === true);
        if (hasAsyncHook && group.matcher) {
          const matchedTools = group.matcher.split('|');
          for (const readOnlyTool of READ_ONLY_TOOLS) {
            expect(matchedTools, `Async PostToolUse matcher should not include read-only tool: ${readOnlyTool}`).not.toContain(readOnlyTool);
          }
        }
      }
    });

    // v7.30.0: PostToolUse dispatcher flattened — per-matcher async entries + auto-lint sync (#1284)
    it('should have flattened PostToolUse matcher groups with correct structure', () => {
      const postToolGroups = hooksConfig.hooks.PostToolUse || [];

      // Write|Edit group: auto-lint (sync) + redact-secrets, config-auditor, commit-nudge (async)
      const writeEditGroup = postToolGroups.find(g => g.matcher === 'Write|Edit');
      expect(writeEditGroup, 'Write|Edit group should exist').toBeDefined();
      const writeEditAutoLint = writeEditGroup!.hooks.find(h => commandPath(h).includes('posttool/auto-lint'));
      expect(writeEditAutoLint, 'Write|Edit should have auto-lint').toBeDefined();
      expect(writeEditAutoLint!.async, 'auto-lint should be sync (not async)').not.toBe(true);

      // Bash group: redact-secrets, commit-nudge (async)
      const bashGroup = postToolGroups.find(g => g.matcher === 'Bash');
      expect(bashGroup, 'Bash group should exist').toBeDefined();

      // Agent|TaskUpdate|TaskCreate group: team-member-start (async)
      const agentGroup = postToolGroups.find(g => g.matcher === 'Agent|TaskUpdate|TaskCreate');
      expect(agentGroup, 'Agent|TaskUpdate|TaskCreate group should exist').toBeDefined();

      // Skill group: fingerprint-saver (async)
      const skillGroup = postToolGroups.find(g => g.matcher === 'Skill');
      expect(skillGroup, 'Skill group should exist').toBeDefined();

      // Catch-all group — M121 #1489: now a single dispatcher that fans out
      // webhook-forwarder + metrics-bridge + context-crossing-warn in-process.
      const catchAllGroup = postToolGroups.find(g =>
        g.matcher === 'Bash|Write|Edit|Agent|TaskUpdate|TaskCreate|Skill|NotebookEdit'
      );
      expect(catchAllGroup, 'catch-all dispatcher group should exist').toBeDefined();
      const dispatcher = catchAllGroup!.hooks.find(h =>
        commandPath(h).includes('posttool/metrics-dispatcher'),
      );
      expect(dispatcher, 'catch-all should route to metrics-dispatcher').toBeDefined();
      // Dispatcher is sync — async fan-out happens inside via Promise.allSettled
      expect(dispatcher!.async, 'dispatcher is sync (inner handlers race async)').not.toBe(true);
    });
  });

  describe('Async Dispatcher Configuration (Issue #653)', () => {
    it('should have all async dispatchers using run-hook.mjs with async: true', () => {
      // Issue #653: Native async: true replaces fire-and-forget spawn pattern.
      // No timeout field needed — CC manages async hook lifecycle natively.
      const allHooks: Hook[] = [];
      for (const eventGroups of Object.values(hooksConfig.hooks)) {
        for (const group of eventGroups) {
          allHooks.push(...group.hooks);
        }
      }

      // v7.30.0: SessionStart, Notification, TeammateIdle, SubagentStop dispatchers flattened (#1264)
      // v7.30.0: PostToolUse dispatcher flattened — per-matcher async entries + auto-lint sync (#1284)
      // Only stop remains as a unified dispatcher
      const asyncDispatchers: string[] = [];

      // Spot-check representative flattened entries
      const flattenedAsyncEntries = [
        'lifecycle/pattern-sync-pull',
        'notification/notify',
        'teammate-idle/progress-reporter',
        'posttool/commit-nudge',
        'posttool/task/team-member-start',
        'posttool/expect/fingerprint-saver',
      ];

      for (const hookPath of asyncDispatchers) {
        const hook = allHooks.find(h => commandPath(h).includes(hookPath));
        expect(hook, `Dispatcher ${hookPath} should exist`).toBeDefined();
        expect(commandPath(hook), `${hookPath} should use run-hook.mjs`).toContain('run-hook.mjs');
        expect(commandPath(hook), `${hookPath} should NOT use run-hook-silent.mjs`).not.toContain('run-hook-silent.mjs');
        expect(hook!.async, `${hookPath} should have async: true`).toBe(true);
      }

      for (const hookPath of flattenedAsyncEntries) {
        const hook = allHooks.find(h => commandPath(h).includes(hookPath));
        expect(hook, `Flattened entry ${hookPath} should exist`).toBeDefined();
        expect(hook!.async, `${hookPath} should have async: true`).toBe(true);
      }
    });
  });
});
