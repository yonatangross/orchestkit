// DERIVED FILE — edit spec/cc-output-keys.spec.yml, then mirror the change here.
//
// Source of truth: spec/cc-output-keys.spec.yml
// Drift gate:     node scripts/derive-cc-output-keys.mjs --check
//
// This header used to say "Regenerate: node scripts/derive-cc-output-keys.mjs",
// which was FALSE: that script only ever READS this module (it imports it to
// compare against the binary) and contains no write path. A maintainer
// following the instruction got a printed report and an unchanged file, and
// could reasonably believe the file had been re-derived from the binary when
// nothing was rewritten (#3418). Until an emit path exists, the sync is manual:
// spec first, this file second, in the same commit, and the --check gate
// arbitrates against the shipped binary.
//
// Editing this file WITHOUT the spec is the exact failure it exists to prevent.
// The Sets it replaces were hand-typed, drifted from CC's real contract, and
// silently stripped valid output from six live hooks for as long as they
// existed.

/** CC version this contract was derived from. */
export const CC_VERSION = '2.1.332';

/**
 * Events on which CC reads hookSpecificOutput at all.
 * Emitting hookEventName outside this set is inert: CC's validator rejects the
 * envelope ("missing required field hookEventName") and drops the decision.
 *
 * Closed set = hookEventName:R("X") literals in the shipped binary's output
 * schema union (23 on CC 2.1.332: the 22 on 2.1.278 plus PreSkillShellCommand),
 * plus HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS.
 * The derive script's check mode arbitrates this Set bidirectionally (#4291).
 *
 * PostCompact is deliberately ABSENT. It used to be the one reviewed
 * exception; a live run (CC 2.1.353, 2026-12-20) showed Claude Code rejecting
 * {hookEventName: 'PostCompact'} with the same validation error as a made-up
 * event name. See the spec's events_with_hook_specific_output_removed.
 */
export const EVENTS_WITH_HOOK_EVENT_NAME = new Set([
  // CC 2.1.278 output-schema union (hookEventName:R("...")):
  'CwdChanged',
  'Elicitation',
  'ElicitationResult',
  'FileChanged',
  'MessageDisplay',
  'Notification',
  'PermissionDenied',
  'PermissionRequest',
  'PostModelSwitch',
  'PostToolBatch',
  'PostToolUse',
  'PostToolUseFailure',
  'PreModelSwitch',
  // CC 2.1.332 added this variant (fires before a skill's injected shell
  // command runs; decision-only, no additionalContext variant).
  'PreSkillShellCommand',
  'PreToolUse',
  'SessionStart',
  'Setup',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'UserPromptExpansion',
  'UserPromptSubmit',
  'WorktreeCreate',
]);

/**
 * hookEventName events the binary's R("...") extract does NOT name, but the
 * derive script's check mode treats as PROVEN rather than DRIFT.
 *
 * Empty. PostCompact was the only entry (#4291: input schema and
 * executePostCompactHooks, no output variant). A live run (CC 2.1.353,
 * 2026-12-20) settled it the other way: Claude Code rejects the envelope, so
 * it left EVENTS_WITH_HOOK_EVENT_NAME too. No live output changed: no ork
 * hook is registered on PostCompact, and the only envelope the contract
 * allowed there (the label alone) was already dropped as name-only. Do not
 * add an exception on documentation absence or schema shape alone.
 */
export const HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS = new Set([]);

/**
 * Events on which CC reads additionalContext.
 *
 * Stop, SubagentStop and PostToolBatch were MISSING from the hand-typed list
 * this replaces. CC documents all three verbatim; see the spec's evidence
 * block. Six ork hooks were emitting into the void because of it.
 *
 * Notification, Setup, PostModelSwitch and UserPromptExpansion were added from
 * the CC 2.1.278 output-schema union (#4291): each declares additionalContext
 * in its hookSpecificOutput variant. Without them the guard drops the whole
 * envelope (EVENTS_WITH_HOOK_EVENT_NAME miss) or strips the key after the name
 * list is fixed. They live in ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED (schema
 * accept only), not in the trace-and-observe reviewed list.
 *
 * SubagentStart was added on a live delivery run (CC 2.1.353, 2026-12-19):
 * a hook's nonce reached the subagent and came back in the final result. It
 * is in ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS with that run as evidence.
 * Context here reaches a subagent's prompt, so any emitter must not copy
 * untrusted text (tool output, web content) into it.
 */
export const EVENTS_WITH_ADDITIONAL_CONTEXT = new Set([
  'Notification',
  'PostModelSwitch',
  'PostToolBatch',
  'PostToolUse',
  'PostToolUseFailure',
  'PreToolUse',
  'SessionStart',
  'Setup',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'UserPromptExpansion',
  'UserPromptSubmit',
]);

/**
 * additionalContext events the binary's prose does NOT name, but the
 * derive script's check mode treats as PROVEN rather than DRIFT.
 *
 * The gate is bidirectional (#3418): an EVENTS_WITH_ADDITIONAL_CONTEXT entry
 * uncorroborated by the binary now fails check mode UNLESS it is listed here
 * or in ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED.
 * Membership here requires trace-and-observe evidence — emitting hook ->
 * output builder -> hookSpecificOutput.additionalContext with a matching
 * hookEventName -> observed arriving in the model's context — recorded in
 * spec/cc-output-keys.spec.yml's additionalContext.reviewed_exceptions, with
 * a citation. Do NOT add an event here on documentation-prose absence alone
 * or on schema shape alone; that is the exact unproven-assertion shape this
 * gate exists to catch. Schema-only membership belongs in
 * ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED (#4291 HOLD).
 *
 * PostToolUseFailure was settled 2026-08-12 (issue #3457 follow-up): a live
 * firing could not be forced (it requires a genuine tool-execution exception
 * or user interrupt, not an ordinary tool_use_error), so this was proven by
 * tracing the shipped 2.1.228 binary's executor strings instead — the
 * PostToolUseFailure code block carries `hook_additional_context` in the same
 * position as PostToolUse's own block (already proven live, above), and a
 * negative control (PermissionRequest, no additionalContext support) carries
 * no such marker anywhere nearby. See spec/cc-output-keys.spec.yml for the
 * full trace.
 *
 * PostCompact is deliberately ABSENT — not merely unreviewed, but REMOVED
 * from EVENTS_WITH_ADDITIONAL_CONTEXT entirely. The same binary trace used to
 * settle PostToolUseFailure above found `hook_additional_context` absent from
 * every one of PostCompact's string-block occurrences, confirming #3321's
 * original finding over its later "Correction 1" push-back (which cited only
 * this repo's own allow-list and a guard unit test, not independent CC
 * evidence). lifecycle/post-compact-recovery.ts no longer builds
 * hookSpecificOutput.additionalContext for it.
 */
export const ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS = new Set([
  'PreToolUse',
  'UserPromptSubmit',
  'SessionStart',
  'PostToolUse',
  'PostToolUseFailure',
  // Live delivery run, CC 2.1.353, 2026-12-19: see the spec's evidence block.
  'SubagentStart',
]);

/**
 * additionalContext events the binary's prose does NOT name, exempt from
 * reverse-arm DRIFT because the output-schema union declares the key on that
 * event's hookSpecificOutput variant (#4291).
 *
 * This is NOT trace-and-observe. Check mode prints these under
 * "ACCEPTED BY SCHEMA (runtime delivery unproven)". Do not move an event here
 * into ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS without a live delivery proof.
 */
export const ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED = new Set([
  'Notification',
  'Setup',
  'PostModelSwitch',
  'UserPromptExpansion',
]);

/**
 * Per-key event allow-lists for the keys beyond hookEventName/additionalContext.
 * A key absent from this map is not guarded — that is a coverage gap, not a
 * permission. Track additions in the spec, never here.
 */
export const KEY_EVENTS = new Map([
  // PermissionRequest removed from permissionDecision* (F11 / SC47): that
  // event answers with nested decision.behavior, not permissionDecision.
  // PreSkillShellCommand added on a live run (CC 2.1.353, 2026-12-20): deny
  // blocks the skill-injected command, allow adds nothing. It can block, never
  // approve or rewrite; see the spec's permissionDecision evidence.
  ['permissionDecision', new Set(['PreToolUse', 'PreModelSwitch', 'PreSkillShellCommand'])],
  ['permissionDecisionReason', new Set(['PreToolUse', 'PreModelSwitch', 'PreSkillShellCommand'])],
  ['decision', new Set(['PermissionRequest'])],
  ['retry', new Set(['PermissionDenied'])],
  ['worktreePath', new Set(['WorktreeCreate'])],
  // Not PreSkillShellCommand, although the Agent SDK types it there: Claude
  // Code turns an updatedInput on that event into a deny and never applies it
  // (live run, CC 2.1.353, 2026-12-20; spec updatedInput note).
  ['updatedInput', new Set(['PreToolUse'])],
  ['updatedToolOutput', new Set(['PostToolUse', 'PostToolUseFailure'])],
  ['updatedMCPToolOutput', new Set(['PostToolUse'])],
  ['displayContent', new Set(['MessageDisplay'])],
  ['action', new Set(['Elicitation', 'ElicitationResult'])],
]);

/**
 * (key, event) pairs KEY_EVENTS asserts although the declared source (binary
 * prose or the Agent SDK's typed hookSpecificOutput variants) does not, kept
 * because a live run settled them. Same role as
 * HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS: a check that arbitrates KEY_EVENTS
 * must report these as reviewed, not as drift. Every pair here must also be
 * in KEY_EVENTS. Do not add a pair on documentation absence or schema shape
 * alone.
 *
 * updatedToolOutput on PostToolUseFailure: the SDK types omit it, but a live
 * run (CC 2.1.353, 2026-12-19) showed Claude Code replacing the result of a
 * failed Bash and a failed Read with the hook's value. See the spec's
 * key_events_reviewed_exceptions.
 */
export const KEY_EVENTS_REVIEWED_EXCEPTIONS = new Map([
  ['updatedToolOutput', new Set(['PostToolUseFailure'])],
]);

/**
 * (key, event) pairs the Agent SDK types declare and KEY_EVENTS deliberately
 * leaves out, because a live run settled them. A check that arbitrates
 * KEY_EVENTS must report these as reviewed, not as drift. No pair here may
 * also be in KEY_EVENTS. Reason and evidence per pair: the spec's
 * key_events_reviewed_exclusions (parity enforced by
 * src/hooks/src/__tests__/hook-contract-sdk-diffs.test.ts).
 */
export const KEY_EVENTS_REVIEWED_EXCLUSIONS = new Map([
  ['updatedInput', new Set(['PreSkillShellCommand'])],
]);

/**
 * Keys the spec records as UNVERIFIED. The guard must not strip these — an
 * unverified key is "we do not know", and stripping on ignorance is how the
 * previous guard broke Stop.
 */
export const UNVERIFIED_KEYS = new Set([
  'watchPaths',
  'updatedPermissions',
  'sessionTitle',
]);
