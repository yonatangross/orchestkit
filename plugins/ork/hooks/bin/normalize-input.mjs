/**
 * Normalize a hook payload before any handler sees it.
 *
 * bin/run-hook.mjs runs on import, so a test cannot import it. This module has no side effects:
 * the runner and src/__tests__/bin/normalize-input.test.ts use the same function (#5859).
 *
 * The runner loads this file with a guarded dynamic import. Do not turn that into a static import:
 * a static import that fails exits 1 before the runner can block, and Claude Code reads exit 1 as
 * non-blocking, so every security hook would let the call through.
 */

import { projectDirFromCwd } from './project-dir.mjs';

/**
 * Validate that a string looks like a filesystem path, not JSON or garbage.
 * Rejects strings starting with '{', '[', or containing null bytes.
 */
export function isValidPath(s) {
  if (typeof s !== 'string' || s.length === 0) return false;
  if (s.startsWith('{') || s.startsWith('[') || s.includes('\0')) return false;
  return true;
}

/**
 * Normalize hook input to handle CC version differences.
 * CC 2.1.19+ uses tool_input, older versions may use toolInput. Changes `input` and returns it.
 *
 * @param {Record<string, any>} input - The parsed payload
 * @param {{ hookName: string, pluginRoot: string }} runner - The hook being run and the plugin root
 */
export function normalizeInput(input, { hookName, pluginRoot }) {
  // Whether stdin actually delivered a payload. This function backfills
  // tool_input/session_id/hook_event below, so by return time the object is
  // never keyless: capture emptiness at entry. emitHookResult hands it to
  // output-guard: a verdict computed on no input (the #3415 watchdog, a
  // stdin error, an unparseable body) is noise and never reaches CC.
  const emptyPayload = Object.keys(input).length === 0;
  if (!input.tool_input && input.toolInput) {
    input.tool_input = input.toolInput;
  }
  if (!input.tool_input) {
    input.tool_input = {};
  }

  // CC 2.1.92 fix: streaming could emit array/object tool_input fields as
  // JSON-encoded strings (e.g. "[1,2]" instead of [1,2]). CC fixed this in
  // 2.1.92, but we defensively unwrap any string-encoded arrays/objects to
  // protect hooks on older CC versions or if the bug regresses.
  // Skip known string fields (command, file_path, content, etc.) to avoid
  // mangling legitimate string values that happen to look like JSON.
  const STRING_FIELDS = new Set([
    'command', 'file_path', 'content', 'old_string', 'new_string',
    'pattern', 'description', 'prompt', 'skill', 'args', 'path',
  ]);
  for (const [key, val] of Object.entries(input.tool_input)) {
    if (STRING_FIELDS.has(key)) continue;
    if (typeof val === 'string' && (val.startsWith('[') || val.startsWith('{'))) {
      try {
        const parsed = JSON.parse(val);
        if (typeof parsed === 'object' && parsed !== null) {
          input.tool_input[key] = parsed;
        }
      } catch {
        // Not valid JSON: leave as-is
      }
    }
  }

  input.tool_name = input.tool_name || input.toolName || '';
  input.session_id = input.session_id || input.sessionId || process.env.CLAUDE_SESSION_ID || '';
  // CC sends hook_event_name; OrchestKit types use hook_event. Fallback is
  // 'unknown', not '': an empty string isn't nullish, so a downstream `??
  // 'unknown'` check silently never fires on it, and a non-empty
  // supportedEvents allowlist silently drops it. See #2590 event-field bug.
  input.hook_event = input.hook_event || input.hook_event_name || 'unknown';
  // SubagentStart/SubagentStop send `cwd` instead of `project_dir`
  // Validate each candidate: reject JSON strings that leak from hook stdout (#1250)
  // `cwd` follows every `cd`, so it is resolved up to its project root (#5614).
  const fromCwd = isValidPath(input.cwd)
    ? projectDirFromCwd(input.cwd, process.env.CLAUDE_PROJECT_DIR)
    : undefined;
  const candidates = [input.project_dir, input.projectDir, fromCwd, process.env.CLAUDE_PROJECT_DIR];
  input.project_dir = candidates.find(isValidPath) || '.';
  input.plugin_root = pluginRoot;
  // The review gate validates the requested tool arguments. The session's
  // agent type is not a requested reader, and trace IDs are not Workflow keys.
  if (hookName !== 'skill/review-post-gate') {
    // SubagentStart/SubagentStop send `agent_type` at top level (not in tool_input)
    if (input.agent_type && !input.tool_input.subagent_type) {
      input.tool_input.subagent_type = input.agent_type;
    }
    if (input.agent_id && !input.tool_input.agent_id) {
      input.tool_input.agent_id = input.agent_id;
    }
    // CC 2.1.139: parent_agent_id for trace stitching, mirrored to tool_input
    if (input.parent_agent_id && !input.tool_input.parent_agent_id) {
      input.tool_input.parent_agent_id = input.parent_agent_id;
    }
  }
  // CC 2.1.145: background_tasks + session_crons land at the top level on
  // Stop/SubagentStop. Hooks read them directly off `input`: no mirroring
  // into tool_input. Defensive: if CC sends them as a JSON-encoded string
  // (shouldn't, but normalizeInput defensively unwraps elsewhere), parse it.
  for (const key of ['background_tasks', 'session_crons']) {
    const val = input[key];
    if (typeof val === 'string' && (val.startsWith('[') || val.startsWith('{'))) {
      try {
        input[key] = JSON.parse(val);
      } catch {
        // Leave as-is if unparseable
      }
    }
  }
  // Non-enumerable: hooks see this object. stop-failure-handler logs
  // Object.keys(input) on unknown reasons, subagent-stop/unified-dispatcher
  // logs the key list at debug, and any JSON.stringify/spread of the input
  // would carry the marker out of the runner. An enumerable internal field
  // leaks into every hook's input view; a non-enumerable one stays readable
  // (emitHookResult reads it directly) but invisible to enumeration.
  // Redefining also defeats a spoofed __orkEmptyPayload in the payload itself:
  // a non-empty input always lands here with emptyPayload === false.
  Object.defineProperty(input, '__orkEmptyPayload', {
    value: emptyPayload,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return input;
}
