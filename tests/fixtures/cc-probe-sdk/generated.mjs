// Synthetic stand-in for src/hooks/bin/cc-output-keys.generated.mjs.
export const CC_VERSION = '2.1.900';

export const EVENTS_WITH_HOOK_EVENT_NAME = new Set([
  'Notification',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'PreSkillShellCommand',
  'PreToolUse',
  'Stop',
  'SubagentStart',
  'PostCompact',
]);

export const HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS = new Set(['PostCompact']);

export const EVENTS_WITH_ADDITIONAL_CONTEXT = new Set([
  'Notification',
  'PostToolUse',
  'PostToolUseFailure',
  'PreToolUse',
  'Stop',
  'SubagentStart',
]);

export const ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS = new Set(['PreToolUse']);

export const ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED = new Set(['Notification']);

export const KEY_EVENTS = new Map([
  ['permissionDecision', new Set(['PreToolUse', 'PreSkillShellCommand'])],
  ['permissionDecisionReason', new Set(['PreToolUse', 'PreSkillShellCommand'])],
  ['decision', new Set(['PermissionRequest'])],
  ['updatedInput', new Set(['PreToolUse'])],
  ['updatedToolOutput', new Set(['PostToolUse', 'PostToolUseFailure'])],
]);

export const KEY_EVENTS_REVIEWED_EXCEPTIONS = new Map([
  ['updatedToolOutput', new Set(['PostToolUseFailure'])],
]);

export const KEY_EVENTS_REVIEWED_EXCLUSIONS = new Map([
  ['updatedInput', new Set(['PreSkillShellCommand'])],
]);

export const UNVERIFIED_KEYS = new Set(['updatedPermissions']);
