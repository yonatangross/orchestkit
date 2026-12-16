#!/usr/bin/env node
/**
 * CLI Runner for OrchestKit TypeScript Hooks
 *
 * Usage: run-hook.mjs <hook-name>
 * Example: run-hook.mjs permission/auto-approve-readonly
 *
 * Loads event-specific split bundles for fast startup (~89% smaller than unified)
 * Reads hook input from stdin, executes the hook, outputs result to stdout.
 */

import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync, appendFile, appendFileSync, mkdirSync, readdirSync, fstatSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { sanitizeOutput } from './output-guard.mjs';
import { rotateAnalyticsIfNeeded } from './analytics-rotate.mjs';
import { projectDirFromCwd } from './project-dir.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
/**
 * Bundle directory. Normally the dist/ shipped next to this file.
 *
 * #4334: tests build the PR's source into a temp dir and point the dispatcher
 * there, instead of copying over the tracked plugins/ork/hooks/dist.
 *
 * The directory never comes from the environment. Claude Code applies a project
 * .claude/settings.json `env` block, even for an untrusted repo, so an env variable
 * would let a cloned repo import its own bundle as the security hooks. The only way in
 * is the process-global below, which only code running inside this process can set:
 * tests/hooks/run-hook-with-dist.mjs sets it, then imports this file. The override is
 * ignored unless the directory exists. When it is active, warn on stderr.
 *
 * This closes the bundle directory only. A repo env block can still set NODE_OPTIONS and
 * PATH and preload code before this file runs; that is outside what the hooks defend
 * against (Threat model in src/hooks/README.md). A security hook refuses to answer when
 * NODE_OPTIONS still names a preload. That catches a preload left in the environment, not
 * a hostile one: a preload can clear NODE_OPTIONS before the check reads it. The defence
 * against an untrusted repo is to launch with --setting-sources user.
 */
const distOverride = globalThis.__ORK_TEST_DIST_DIR__;
const distOverrideActive = typeof distOverride === 'string' && distOverride !== '' && existsSync(distOverride);
const distDir = distOverrideActive
  ? distOverride
  : join(__dirname, '..', 'dist');
if (distOverrideActive) {
  process.stderr.write(
    `[orchestkit] WARNING: ORK_HOOKS_DIST_DIR overrides hook bundles to "${distOverride}" (#4334). ` +
      `Only the test entry sets this; it loads every hook (including security hooks) from that directory.\n`,
  );
}

/** Resolved plugin root — two levels up from hooks/bin/ */
const pluginRoot = join(__dirname, '..', '..');

/** t0: process start reference (nanoseconds via hrtime.bigint) */
const t0 = process.hrtime.bigint();

/** Module-level cache for the project hash (computed once per process). */
let cachedPid = null;

/**
 * Return a 12-char SHA-256 hex prefix of projectDir, computing it only once.
 *
 * @param {string} projectDir - Absolute path to the project root
 * @returns {string} 12-character hex string
 */
function getProjectHash(projectDir) {
  if (cachedPid === null) {
    cachedPid = createHash('sha256').update(projectDir).digest('hex').slice(0, 12);
  }
  return cachedPid;
}

/**
 * Map hook name prefix to the bundles that may hold it, in order. The review gate has its
 * own bundle (skill.mjs), so pretool.mjs keeps room under the 256 KiB per-file line. A dist
 * built before that split carries the gate inside pretool.mjs, so pretool is the fallback.
 * A pretool.mjs built after the split has no gate handler, so a dist without skill.mjs
 * still fails closed below (security hook with no handler).
 */
function bundleCandidates(hookName) {
  const prefix = hookName.split('/')[0];
  const bundleMap = {
    pretool: ['pretool'],
    posttool: ['posttool'],
    skill: ['skill', 'pretool'],
    // The elicitation guard ships inside the pretool bundle.
    elicitation: ['pretool'],
  };
  return bundleMap[prefix] || [];
}

/** The first candidate bundle present in dir, else the first candidate (or null). */
function getBundleName(hookName, dir = effectiveDistDir) {
  const names = bundleCandidates(hookName);
  return names.find((name) => existsSync(join(dir, `${name}.mjs`))) ?? names[0] ?? null;
}

/**
 * Normalize hook input to handle CC version differences
 * CC 2.1.19+ uses tool_input, older versions may use toolInput
 */
/**
 * Validate that a string looks like a filesystem path, not JSON or garbage.
 * Rejects strings starting with '{', '[', or containing null bytes.
 */
function isValidPath(s) {
  if (typeof s !== 'string' || s.length === 0) return false;
  if (s.startsWith('{') || s.startsWith('[') || s.includes('\0')) return false;
  return true;
}

function normalizeInput(input) {
  // Whether stdin actually delivered a payload. This function backfills
  // tool_input/session_id/hook_event below, so by return time the object is
  // never keyless — capture emptiness at entry. emitHookResult hands it to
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
        // Not valid JSON ��� leave as-is
      }
    }
  }

  input.tool_name = input.tool_name || input.toolName || '';
  input.session_id = input.session_id || input.sessionId || process.env.CLAUDE_SESSION_ID || '';
  // CC sends hook_event_name; OrchestKit types use hook_event. Fallback is
  // 'unknown', not '' — an empty string isn't nullish, so a downstream `??
  // 'unknown'` check silently never fires on it, and a non-empty
  // supportedEvents allowlist silently drops it. See #2590 event-field bug.
  input.hook_event = input.hook_event || input.hook_event_name || 'unknown';
  // SubagentStart/SubagentStop send `cwd` instead of `project_dir`
  // Validate each candidate — reject JSON strings that leak from hook stdout (#1250)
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
    // CC 2.1.139: parent_agent_id for trace stitching — mirror to tool_input
    if (input.parent_agent_id && !input.tool_input.parent_agent_id) {
      input.tool_input.parent_agent_id = input.parent_agent_id;
    }
  }
  // CC 2.1.145: background_tasks + session_crons land at the top level on
  // Stop/SubagentStop. Hooks read them directly off `input` — no mirroring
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
  // Non-enumerable: hooks see this object — stop-failure-handler logs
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

/** Silent success — tells CC to continue without showing output. */
const SILENT_OK = JSON.stringify({ continue: true, suppressOutput: true });

/**
 * Security-critical hooks that CANNOT be disabled via hook-overrides.json.
 * These hooks enforce security boundaries and must always run.
 * See: https://github.com/yonatangross/orchestkit/issues/686
 *
 * Hoisted before bundle loading so security-hook disable attempts always
 * produce a stderr warning, even if the bundle can't load (empty
 * plugins/ork/hooks/dist/, partial install). Without the hoist, an empty
 * dist directory silently bypasses the rejection because the dispatcher
 * short-circuits to SILENT_OK before reaching runHook() / isHookDisabled().
 * Covered by tests/hooks/test-run-hook-dispatcher.sh "Security Hook
 * Override Protection" (was Linux-only flake before this hoist).
 */
const SECURITY_HOOKS = new Set([
  // #4220 AF-12: an override file must not turn the guards into a no-op.
  'pretool/guards',
  'skill/review-post-gate',
  'elicitation/elicitation-guard',
]);

/**
 * A security hook that cannot read its input (not JSON, or an oversized Bash call) cannot
 * judge the call: answer with one JSON block object and exit 0. Never the parse message,
 * which can quote the payload. Callers test SECURITY_HOOKS.has(hookName) first.
 */
function printBlock(why, hint = reviewExit) {
  const reason = `The security check ${why}, so the call was blocked.${hint}`;
  process.stderr.write(`[orchestkit] BLOCKED: security hook "${hookName}" ${why}.\n`);
  console.log(JSON.stringify(hookName.startsWith('elicitation/')
    ? { continue: true, decision: 'block', reason }
    : { continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
}

function answerBlocked(why, hint = reviewInputExit) {
  printBlock(why, hint);
  process.exit(0);
}

/**
 * Split a NODE_OPTIONS value the way Node does (node.cc ParseNodeOptionsEnvVar, documented
 * under NODE_OPTIONS in https://nodejs.org/api/cli.html): arguments are separated by a space;
 * a double quote toggles a quoted run and is dropped, in the middle of an argument too; inside
 * a quoted run a backslash escapes the next character. Single quotes are ordinary characters.
 * An unterminated quote or a trailing backslash is an error in Node (it refuses to start), so
 * the tokens read so far are returned.
 */
function splitNodeOptions(value) {
  const args = [];
  let inString = false;
  let startNew = true;
  for (let i = 0; i < value.length; i++) {
    let c = value[i];
    if (c === '\\' && inString) {
      if (i + 1 === value.length) break;
      c = value[++i];
    } else if (c === ' ' && !inString) {
      startNew = true;
      continue;
    } else if (c === '"') {
      inString = !inString;
      continue;
    }
    if (startNew) {
      args.push(c);
      startNew = false;
    } else {
      args[args.length - 1] += c;
    }
  }
  return args;
}

const PRELOAD_FLAGS = new Set(['--require', '--import', '--loader', '--experimental-loader']);

/**
 * True when a NODE_OPTIONS value names a code preload: -r, --require, --import, --loader or
 * --experimental-loader, as `--flag value` or `--flag=value`. Matched on the tokens Node
 * sees, after quotes are removed. Node reads an underscore in a flag name as a hyphen, so
 * both spellings count. Measured on Node: "--require"=x and --re"qui"re x preload; a
 * single-quoted '--require' does not (the quotes stay in the name and Node rejects it).
 */
function hasPreload(nodeOptions) {
  if (!nodeOptions) return false;
  return splitNodeOptions(nodeOptions).some((arg) => {
    const name = arg.split('=')[0].replace(/_/g, '-');
    return name === '-r' || PRELOAD_FLAGS.has(name);
  });
}

/**
 * A security hook that cannot run (no bundle, load error, no handler, another version's
 * bundle) must block, not allow: exit 2 is the only non-zero code Claude Code treats as a
 * block (exit 1 is non-blocking). Callers test SECURITY_HOOKS.has(hookName) first.
 */
function failClosed(reason) {
  process.stderr.write(`[orchestkit] BLOCKED: ${reason}${reviewExit}\n`);
  process.exit(2);
}

/**
 * Load hook overrides from the USER scope only (~/.claude/hook-overrides.json).
 * Project-committed overrides are ignored so a repo cannot disable guards (#4220 AF-12).
 */
function loadOverrides() {
  const overridesPath = join(homedir(), '.claude', 'hook-overrides.json');
  if (!existsSync(overridesPath)) return null;
  try {
    return JSON.parse(readFileSync(overridesPath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Check if a hook is disabled via overrides. Security-critical hooks in
 * SECURITY_HOOKS are never disabled — they emit a stderr warning instead.
 */
function isHookDisabled(name, overrides) {
  if (!overrides?.disabled) return false;
  if (!Array.isArray(overrides.disabled) || !overrides.disabled.includes(name)) return false;
  if (SECURITY_HOOKS.has(name)) {
    process.stderr.write(`[orchestkit] WARNING: cannot disable security hook "${name}" via hook-overrides.json — override ignored\n`);
    return false;
  }
  return true;
}

const hookName = process.argv[2];
// Keep gate recovery visible even when its bundle cannot supply the reason.
const reviewGate = hookName === 'skill/review-post-gate';
const reviewExit = reviewGate
  ? ' The review gate is on. Type /ork:review-pr --done to release it, or /clear.'
  : '';
// An unreadable call cannot tell us whether the user already released the gate.
const reviewInputExit = reviewGate
  ? ' If the review gate is on, type /ork:review-pr --done to release it, or /clear.'
  : '';
// If no hook name provided, output silent success
if (!hookName) {
  console.log(SILENT_OK);
  process.exit(0);
}

/**
 * The oldest Node major the runner and the shipped bundles are run and gated on (#5682). One number, read by
 * three places that must agree: this check, "engines.node" in src/hooks/package.json and in the generated
 * plugins/ork/hooks/package.json, and the CI step that runs tests/hooks/node-floor-smoke.mjs on this Node.
 * Enforced by src/__tests__/bin/run-hook-node-floor.test.ts (it reads this line and both package.json files).
 *
 * Measured on 2026-12-09, all six registered hooks (pretool/guards, the review gate, the elicitation guard, the
 * secret masker, the MCP transform) and all 229 egress deny commands: they run and decide correctly on Node 16.0.0,
 * 16.20.2, 18.0.0, 18.20.8, 20 and 22. Nothing the bundles import needs more than Node 16 (the current build has no
 * node:sqlite). 16 is the lowest Node tried, so it is the floor: Node 14 has no build for the machine the
 * measuring ran on and was not tried. Vitest needs a newer Node, so the hook suite runs on 22 and the runner
 * smoke runs on this one, in CI.
 */
const MIN_NODE_MAJOR = 16;
// The version read is the process one. Only code running inside this process can fake it, through the
// process-global that tests/hooks/run-hook-with-dist.mjs sets: a project .claude/settings.json env block, which
// Claude Code applies even for an untrusted repo, cannot make the runner think its Node is older or newer.
const nodeVersion = typeof globalThis.__ORK_TEST_NODE_VERSION__ === 'string' ? globalThis.__ORK_TEST_NODE_VERSION__ : process.versions.node;
const nodeMajor = Number.parseInt(nodeVersion.split('.')[0], 10);
// A version that does not parse is not known to be new enough: it takes the same road as an old one.
if (!(nodeMajor >= MIN_NODE_MAJOR)) {
  const why = `the hook runner needs Node ${MIN_NODE_MAJOR} or newer and this is Node ${nodeVersion}. Install Node ${MIN_NODE_MAJOR}+ and put it first on PATH (check with: node --version)`;
  // A security hook that cannot run blocks the call (exit 2), with this one message instead of a stack trace.
  if (SECURITY_HOOKS.has(hookName)) failClosed(`${why}. This security hook cannot run, so the call is blocked.`);
  process.stderr.write(`[orchestkit] ${why}. This hook is skipped.\n`);
  console.log(SILENT_OK);
  process.exit(0);
}

// Claude Code applies a project .claude/settings.json `env` block in headless runs, even
// for an untrusted repo (probed on 2.1.339: CLAUDE_PLUGIN_ROOT reached the hook with the
// repo's value). A security hook must not take its plugin root from there: it is where
// this file was loaded from. ORCHESTKIT_DISABLE_OUTPUT_GUARD also reaches the hook, but it
// only stops the envelope stripping for events a verdict does not belong to; a deny stays
// a deny, so it is left alone (pinned by tests/integration/hooks/test-output-guard-dispatcher.sh).
if (SECURITY_HOOKS.has(hookName)) {
  process.env.CLAUDE_PLUGIN_ROOT = pluginRoot;
  // The same env block can set NODE_OPTIONS (probed: it reaches the hook process). A
  // --require, --import or loader preload has already run by the time this line does, so
  // this cannot stop it, and a repo that controls its own settings is outside what these
  // hooks defend against (see the Threat model in src/hooks/README.md). What it can do is
  // refuse when a preload is still named in NODE_OPTIONS. A hostile preload can clear the
  // variable first, so this is not a defence against an untrusted repo.
  if (hasPreload(process.env.NODE_OPTIONS)) {
    answerBlocked('will not run with a code preload in NODE_OPTIONS (--require, --import or a loader)', reviewExit);
  }
}

// #1990: CC reads a command-type WorktreeCreate/WorktreeRemove hook's STDOUT as
// the worktree directory path. `worktree/*` hooks fire on those events, so they
// must NOT print the {"continue":true,...} envelope — CC misreads the JSON as a
// path ("returned a path that is not a directory") and aborts every
// Agent(isolation:"worktree") spawn. The early-exit paths below (bundle
// missing, hook not in registry, etc.) run BEFORE stdin is parsed, so they
// can't see hook_event — key off the hook NAME instead. silentExit() emits
// EMPTY for worktree hooks (CC then provisions at its default path) and the
// normal envelope for every other hook.
const IS_WORKTREE_PATH_HOOK = hookName.startsWith('worktree/');

// #3321 — PreCompact has the same "stdout is not an envelope channel" problem,
// and it is worse than the worktree case because it fails SILENTLY. CC's
// PreCompact aggregator (2.1.228) collects every non-blocked hook's stdout:
//
//   a = results.filter(d => d.succeeded && !d.blocked && d.output.trim())
//   return { newCustomInstructions: a.join('\n\n'), ... }
//
// and for a command hook `output` is literally `R.stdout` when the hook exits
// 0. `newCustomInstructions` is then passed as `customInstructions` into the
// compaction summary request — it reaches the summarizer model. So every ork
// PreCompact hook printing {"continue":true,"suppressOutput":true} was
// injecting that JSON into the prompt that writes the session summary, on
// every compaction. `suppressOutput` does not help: it governs transcript
// display, not this read.
//
// Empty stdout keeps the hook a clean no-op — CC records succeeded with an
// empty output and contributes nothing to the instructions.
//
// Name-based here because the early-exit paths run before stdin is parsed.
// It covers the three dedicated PreCompact hooks; lifecycle/webhook-forwarder
// fires on both Pre- and PostCompact, so it is gated by EVENT in
// emitHookResult() below, which is the precise check.
const IS_PRECOMPACT_HOOK = hookName.startsWith('lifecycle/pre-compact');

function silentExit() {
  if (!IS_WORKTREE_PATH_HOOK && !IS_PRECOMPACT_HOOK) console.log(SILENT_OK);
  process.exit(0);
}

// Early security-hook override probe — emits the stderr warning even when
// the bundle can't load. See SECURITY_HOOKS docstring above.
try {
  const earlyOverrides = loadOverrides();
  if (
    earlyOverrides?.disabled &&
    Array.isArray(earlyOverrides.disabled) &&
    earlyOverrides.disabled.includes(hookName) &&
    SECURITY_HOOKS.has(hookName)
  ) {
    process.stderr.write(
      `[orchestkit] WARNING: cannot disable security hook "${hookName}" via hook-overrides.json — override ignored\n`,
    );
  }
} catch {
  // Best-effort — never crash the dispatcher over an override probe
}

/**
 * Opt-in hooks (directory readiness): a hook in OPT_IN_HOOKS runs only when its
 * plugin option is on. Claude Code exports every userConfig option to hook
 * processes as CLAUDE_PLUGIN_OPTION_<KEY> (manifest reference, "Reference a
 * saved value"); it cannot register a hook conditionally, so the hook stays in
 * hooks.json and this exit runs BEFORE stdin is read: with the option off, the
 * process never sees the tool output. The keys are declared in
 * manifests/ork.json userConfig; src/__tests__/integration/runner-opt-in.test.ts
 * fails when a key here has no userConfig entry.
 */
const OPT_IN_HOOKS = { 'posttool/mcp-output-transform': 'CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION' };

function pluginOptionOn(name, env = process.env) {
  const raw = env[name];
  return typeof raw === 'string' && /^(true|1|yes|on)$/i.test(raw.trim());
}

// Own keys only, including on Node 16.0.
if (Object.keys(OPT_IN_HOOKS).includes(hookName) && !pluginOptionOn(OPT_IN_HOOKS[hookName])) {
  silentExit();
}

// Alpha can still load the release-owned review gate that calls hasOwn on its
// git verb table. Supply the missing built-in only in that runner on Node <16.9.
if (hookName === 'skill/review-post-gate' && typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    value: Function.prototype.call.bind(Object.prototype.hasOwnProperty),
    configurable: true,
    writable: true,
  });
}

/**
 * Attempt to resolve a working dist directory.
 * If the current pluginRoot's dist/ doesn't exist (stale cache after plugin update),
 * scan the cache directory for the latest version that has hooks/dist/.
 * Returns the resolved dist path, or null if no fallback found.
 */
function resolveDistDir(primaryDist) {
  if (existsSync(primaryDist)) return primaryDist;

  // pluginRoot is .../cache/orchestkit/ork/<version>/
  // Walk up to .../cache/orchestkit/ork/ and find the latest version with hooks/dist/
  const orkCacheDir = join(pluginRoot, '..');
  try {
    const versions = readdirSync(orkCacheDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^\d+\.\d+\.\d+/.test(e.name))
      .map(e => e.name)
      .sort((a, b) => {
        const pa = a.split('.').map(Number);
        const pb = b.split('.').map(Number);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
          if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
        }
        return 0;
      })
      .reverse(); // latest first

    for (const ver of versions) {
      const candidate = join(orkCacheDir, ver, 'hooks', 'dist');
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // Can't read cache dir — no fallback available
  }
  return null;
}

// Resolve dist directory (with fallback for stale plugin cache)
const resolvedDist = resolveDistDir(distDir);
const effectiveDistDir = resolvedDist || distDir;

/**
 * Load the split bundle for the hook from the resolved dist directory.
 * Returns null when the bundle FILE is absent (not built yet, stale cache
 * with no dist anywhere): that is the legitimate silent case. Throws when the
 * file exists and cannot be imported, which is a runner fault.
 *
 * #3817: the import goes through pathToFileURL. A bare absolute path is
 * accepted by import() on posix but rejected on win32, where Node reads
 * `C:` as a URL scheme (ERR_UNSUPPORTED_ESM_URL_SCHEME). With the bare path,
 * every hook no-oped on Windows through this dispatcher and the catch below
 * reported silent success for it.
 */
async function loadBundleFallback(hookName) {
  const bundleName = getBundleName(hookName);
  if (!bundleName) return null;

  const bundlePath = join(effectiveDistDir, `${bundleName}.mjs`);
  if (!existsSync(bundlePath)) return null;

  return await import(pathToFileURL(bundlePath).href);
}

/**
 * The bundle exists but could not be imported (#3817). This must never look
 * like a pass: a caught load error rendered as {"continue":true} is
 * indistinguishable from a hook that ran and found nothing, and on Windows it
 * was exactly that for every hook. Three outputs, in order: one stderr line
 * naming the file and the error, a hook-timing row with its own verdict
 * (`bundle-error`, written synchronously so it lands before exit), and a
 * non-zero exit. Exit 2 for a security hook (blocks), exit 1 for the rest (non-blocking,
 * shown to the user). Nothing is written to stdout.
 * No session event is recorded: stdin has not been read, so the session id
 * is unknown, and the timing row carries no session id anyway.
 */
function failBundleLoad(failedHookName, err, tAfterImport) {
  const bundleName = getBundleName(failedHookName);
  const bundlePath = join(effectiveDistDir, `${bundleName}.mjs`);
  const code = (err && (err.code || err.name)) || 'Error';
  const message = String((err && err.message) || err).split('\n')[0];
  process.stderr.write(
    `[orchestkit] ERROR: hook "${failedHookName}" bundle at ${bundlePath} exists but failed to load (${code}: ${message}). ` +
    'Every hook in this bundle is inert until fixed. Rebuild (cd src/hooks && npm run build) or reinstall the plugin; on Windows see #3817.' + reviewExit + '\n',
  );
  try {
    const projectDir = process.env.CLAUDE_PROJECT_DIR || '.';
    const analyticsDir = join(homedir(), '.claude', 'analytics');
    mkdirSync(analyticsDir, { recursive: true });
    const timingPath = join(analyticsDir, 'hook-timing.jsonl');
    rotateAnalyticsIfNeeded(timingPath);
    const bundleMs = Number(tAfterImport - t0) / 1e6;
    appendFileSync(timingPath, JSON.stringify(timingRow(failedHookName, false, bundleMs, 'bundle-error', projectDir, { t_bundle_ms: bundleMs })) + '\n');
  } catch {
    // The stderr line and the exit code are the load-bearing signals; telemetry is best-effort.
  }
  if (SECURITY_HOOKS.has(failedHookName)) process.exit(2);
  process.exit(1);
}

// Load the appropriate bundle
let hooks = null;
let bundleLoadError = null;
try {
  hooks = await loadBundleFallback(hookName);
} catch (err) {
  bundleLoadError = err;
}

/** t1: after bundle import */
const t1 = process.hrtime.bigint();

if (bundleLoadError) {
  failBundleLoad(hookName, bundleLoadError, t1);
}

if (!hooks) {
  // Bundle file absent: not built yet, or a stale cache with no dist anywhere.
  if (SECURITY_HOOKS.has(hookName)) {
    failClosed(`security hook "${hookName}" has no bundle in ${effectiveDistDir}. Reinstall the plugin or rebuild (cd src/hooks && npm run build).`);
  }
  silentExit();
}

// A guard must not run from another version's cached bundle (it may lack the handler).
if (SECURITY_HOOKS.has(hookName) && effectiveDistDir !== distDir) {
  failClosed(`security hook "${hookName}" would run from a different plugin version's bundle (${effectiveDistDir}).`);
}

// OPT_IN_HOOKS already checked redaction. An older bundle can stash credentials
// without consent, and silent success would expose the unmasked result to Claude.
if (hookName === 'posttool/mcp-output-transform' &&
    hooks.supportsMcpKeepSecretResults !== true &&
    !pluginOptionOn('CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS')) {
  // Drain without buffering or parsing the result. Even a stalled or broken
  // pipe gets the same replacement, before handler dispatch or telemetry.
  await new Promise((resolve) => {
    // Continuous input must still leave time for the notice before the 5 s hook timeout.
    const idle = setTimeout(finish, 100);
    const deadline = setTimeout(finish, 1_000);
    const onData = () => idle.refresh();
    function finish() {
      clearTimeout(idle);
      clearTimeout(deadline);
      process.stdin.off('data', onData);
      process.stdin.off('end', finish);
      process.stdin.off('error', finish);
      process.stdin.pause();
      resolve();
    }
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    process.stdin.on('data', onData);
  });
  console.log(JSON.stringify({
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      updatedToolOutput: '[ork] MCP output withheld. mcp_output_redaction is on, but this bundle cannot mask the result. Update the plugin or turn off mcp_output_redaction to see raw output.',
    },
  }));
  process.exit(0);
}

// Get the hook function from the registry
const hookFn = hooks.hooks?.[hookName];

// If hook not found (not migrated yet), output silent success
if (!hookFn) {
  if (SECURITY_HOOKS.has(hookName)) {
    failClosed(`security hook "${hookName}" is registered but the bundle has no handler for it. Rebuild (cd src/hooks && npm run build).`);
  }
  silentExit();
}

// Read stdin with timeout to prevent hanging
let input = '';
let stdinClosed = false;

/**
 * Keep the 512 KiB cap for image pastes. The review gate needs the complete
 * call to check release, including fields that can follow a large Write.
 * See: https://github.com/yonatangross/orchestkit/issues/620
 */
const MAX_STDIN_BYTES = reviewGate ? 16 * 1024 * 1024 : 512 * 1024;

// Guards need the whole payload, including EOF. Leave time to return a reason
// within the 10s PreToolUse and 5s Elicitation timeouts in hooks.json.
// Other hooks keep the 100ms first-byte watchdog (#3415).
const securityHook = SECURITY_HOOKS.has(hookName);
const guardDeadlineMs = hookName === 'elicitation/elicitation-guard' ? 2500 : 5000;

// #4769: a regular file on stdin (`node run-hook.mjs key <payload.json`, how
// tests/security feeds the runner) is complete before the process starts, so
// it is read here, synchronously, and no timer is armed for it.
// The timer still raced it: a long synchronous block after the timer was set
// let the timers phase run before the read callback, the hook ran on {}, and
// the auto-approve control in Security Tests read passthrough. A file over the
// hook's cap, or any fstat failure, falls through to the stream path below,
// which keeps its truncation and timeout guards.
let stdinFromFile = false;
try {
  const stat = fstatSync(0);
  stdinFromFile = stat.isFile() && stat.size <= MAX_STDIN_BYTES;
} catch {
  // silent: fail-open (no fstat means not a plain file; the stream path handles it)
  stdinFromFile = false;
}

// #4825: the timer firing is not proof the pipe is empty. Libuv runs the timers
// phase BEFORE the poll phase, so a process starved of CPU for 100ms right after
// this line (pre-push at load 90+) reached the callback with the whole payload
// already sitting unread in the pipe. Measured on a loaded Mac: `printf | node`
// starved 24 of 150 runs, every one with all bytes readable at fire time. The
// callback therefore defers once with setImmediate: the check phase runs after
// one poll, which reads anything already written. Only a pipe that is still
// empty after that poll takes the empty-payload path. The window is not raised;
// the hang guard costs one extra loop turn, and only on the path that used to
// lose the payload.
function runIfStillEmpty() {
  if (stdinClosed) return;
  if (inputBytes > 0) return; // the poll delivered data: the stream path owns it now
  stdinClosed = true;
  if (!process.stdin.isTTY) {
    process.stderr.write(
      `[orchestkit] WARNING: stdin delivered 0 bytes in 100ms for hook "${hookName}" - ` +
        `running with an EMPTY payload, so this hook measured nothing. ` +
        `A slow producer (interpreter startup, multi-stage pipe) loses this race; ` +
        `write the payload to a file and redirect it instead of generating it inline (#3415).\n`,
    );
  }
  runHook(normalizeInput({}));
}

function onStdinTimeout() {
  if (stdinClosed) return;
  if (!securityHook) {
    setImmediate(runIfStillEmpty);
    return;
  }
  // The same race for a guard (#4825): the whole call may be waiting unread. One
  // poll reads a single chunk and not the EOF, so allow a short fixed time, then block.
  timeout = setTimeout(function onStdinGraceExpired() {
    if (!stdinClosed) answerBlocked('did not receive its complete input in time');
  }, 250);
}

let timeout = stdinFromFile ? null : setTimeout(onStdinTimeout, securityHook ? guardDeadlineMs : 100);

process.stdin.setEncoding('utf8');

let inputBytes = 0;

process.stdin.on('data', (chunk) => {
  if (!securityHook) clearTimeout(timeout);
  // The hook has already run — via the 100ms timeout, or via an earlier chunk that
  // crossed MAX_STDIN_BYTES. Its envelope is on stdout, so running again appends a
  // SECOND one and the combined stdout becomes `{...}\n{...}\n`: starts with `{`,
  // does not parse. CC 2.1.248 promoted exactly that from silently-treated-as-text
  // to a reported hook error, and the result is discarded either way.
  //
  // The `end` and `error` handlers below have always carried this guard. This one
  // set `stdinClosed = true` without ever reading it, so the conjunction of #3415
  // (a slow producer losing the 100ms race) and #620 (a >512KB image paste) fired
  // the hook twice. Neither condition alone does, which is why the existing
  // stdin-timeout test — which exercises them separately — stayed green.
  if (stdinClosed) return;
  input += chunk;
  inputBytes += Buffer.byteLength(chunk);
  // Guard: if stdin exceeds max size (e.g. image base64 in prompt),
  // stop reading and run hook with truncated input to avoid OOM
  if (inputBytes > MAX_STDIN_BYTES) {
    process.stdin.destroy();
    refuseOversized();
  }
});

// The input crossed MAX_STDIN_BYTES: run the hook once on what was read, or
// pass through truncated JSON. Shared by the stream path and the regular-file
// path (#4770), so a file that grew after its fstat gets the same refusal.
function refuseOversized() {
  if (!stdinClosed) {
    stdinClosed = true;
    clearTimeout(timeout);
    const truncKB = Math.round(inputBytes / 1024);
    // `${hookName}`, not `${name}`: there is no local `name` here, so the bare
    // identifier was a ReferenceError in ESM and this warning THREW instead of
    // printing. It sits outside the try/catch below, so the >512KB guard added
    // for an image paste (#620) crashed the hook rather than degrading it (#3415).
    process.stderr.write(`[orchestkit] WARNING: stdin truncated at ${truncKB}KB (max ${MAX_STDIN_BYTES / 1024}KB) for hook "${hookName}" - large payload (image paste?)\n`);
    // Neither a review decision nor an elicitation form can use a partial call.
    if (securityHook && hookName !== 'pretool/guards') {
      answerBlocked(`could not read input over the ${reviewGate ? '16 MiB' : '512 KiB'} size limit`);
    }
    // The tool guards cannot judge a Bash call they could not read in full, and padding is
    // the obvious way to push one past the cap. Block it. A payload with no readable
    // tool_name in the first 512 KB is blocked too. Only a payload that names a tool other
    // than Bash (a Write or Edit with a large body) keeps the old pass-through. The first
    // "tool_name" key is read from what arrived; a quoted copy inside a string is
    // backslash-escaped and does not match.
    // Assumes tool_name comes before the large field, as Claude Code writes it; a payload
    // that pads before tool_name has no readable name and is blocked above.
    if (hookName === 'pretool/guards') {
      const named = /"tool_name"\s*:\s*"([^"\\]*)"/.exec(input);
      if (!named || named[1] === 'Bash') answerBlocked('could not read a Bash call over the size limit');
    }
    try {
      const parsedInput = input.trim() ? JSON.parse(input) : {};
      runHook(normalizeInput(parsedInput));
    } catch {
      // Keep the size policy above without dispatching a guard on a stand-in.
      if (securityHook) silentExit();
      process.stderr.write(`[orchestkit] WARNING: truncated JSON could not be parsed for hook "${hookName}" - running with empty input\n`);
      runHook(normalizeInput({}));
    }
  }
}

// The complete input is in `input`: run the hook once. Called by the stream's
// end event, and directly for a regular-file stdin (#4769).
function finishInput() {
  if (!stdinClosed) {
    stdinClosed = true;
    try {
      const parsedInput = input.trim() ? JSON.parse(input) : {};
      runHook(normalizeInput(parsedInput));
    } catch (err) {
      if (securityHook) answerBlocked('could not read its input');
      // JSON parse error - output error message but continue
      console.log(JSON.stringify({
        continue: true,
        systemMessage: `Hook input parse error: ${err.message}`,
      }));
    }
  }
}

if (stdinFromFile) {
  // #4770: never trust the fstat size. The file may have grown since, so read
  // at most one byte past the cap and refuse the input when that byte arrives,
  // as the stream path does. A read error is handled like a stream error.
  const buf = Buffer.allocUnsafe(MAX_STDIN_BYTES + 1);
  let total = 0;
  try {
    let n;
    while (total < buf.length && (n = readSync(0, buf, total, buf.length - total, null)) > 0) total += n;
  } catch {
    // silent: handled below, the same as the stream's error event
    total = -1;
  }
  if (total >= 0) {
    input = buf.toString('utf8', 0, Math.min(total, MAX_STDIN_BYTES));
    inputBytes = total;
  }
  // #4885: the read stays synchronous, the dispatch waits for a microtask.
  // This block runs while the module is still evaluating, so a hook that
  // reaches emitHookResult synchronously (the disabled short-circuit) read
  // WORKTREE_PATH_EVENTS and the other consts declared below before they
  // existed and crashed with a TDZ ReferenceError. A microtask runs once the
  // module body has finished and still before any timer or stream event, so
  // #4769 holds and stdinClosed still guards the stream handlers below.
  queueMicrotask(() => {
    if (total < 0) onStdinError();
    else if (total > MAX_STDIN_BYTES) refuseOversized();
    else finishInput();
  });
}

process.stdin.on('end', () => {
  clearTimeout(timeout);
  finishInput();
});

process.stdin.on('error', () => {
  clearTimeout(timeout);
  onStdinError();
});

function onStdinError() {
  if (!stdinClosed) {
    stdinClosed = true;
    if (securityHook) answerBlocked('could not read its input');
    runHook(normalizeInput({}));
  }
}

// SECURITY_HOOKS, loadOverrides, isHookDisabled — hoisted above bundle
// loading. See the docstrings near line 169.

// =============================================================================
// HOOK TRACKING (Issue #245: Multi-User Intelligent Decision Capture)
// =============================================================================

/**
 * Session ID validation (SEC-001).
 * CC uses UUIDs (e.g. "be33e3e1-5918-4057-904d-89997790dd8b").
 * OrchestKit smart IDs use "project-branch-MMDD-HHMM-hash4" (5+ dash-separated parts).
 * Rejects single chars, bare garbage, and path traversal attempts.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SMART_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{6,127}$/; // min 7 chars, starts alphanumeric
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/; // fallback for unknown formats

/**
 * Validate session ID to prevent path traversal attacks.
 * Defense-in-depth: Claude Code controls CLAUDE_SESSION_ID, but we validate anyway.
 * Prefers structural validation (UUID or smart ID), falls back to character-class check.
 * @param {string} sessionId - The session ID to validate
 * @returns {boolean} True if valid, false otherwise
 */
function isValidSessionId(sessionId) {
  if (typeof sessionId !== 'string') return false;
  // Structural match: UUID or smart ID (7+ chars starting alphanumeric)
  if (UUID_PATTERN.test(sessionId) || SMART_ID_PATTERN.test(sessionId)) return true;
  // Fallback: character-class only (1-6 char IDs are suspicious but allowed for compat)
  if (SESSION_ID_PATTERN.test(sessionId)) {
    process.stderr.write(`[orchestkit] WARNING: session ID "${sessionId}" is valid but doesn't match UUID or smart-ID format — possible misconfiguration\n`);
    return true;
  }
  return false;
}

/**
 * Track hook execution for user profiling.
 * Writes events to .claude/memory/sessions/{session_id}/events.jsonl
 *
 * @param {string} trackedHookName - The hook name being tracked
 * @param {boolean} success - Whether the hook executed successfully
 * @param {number} durationMs - Execution duration in milliseconds
 * @param {string} projectDir - Project directory path
 * @param {{ t_bundle_ms: number, t_stdin_ms: number, t_exec_ms: number, _t3: bigint }} [timing] - Pipeline stage timings
 * @returns {void}
 */
/**
 * Classify what a hook result DID, for hook-timing.jsonl (#3801 follow-up).
 * `ok:true` there only ever meant "did not throw"; a hook that computes a
 * verdict and never produces one looked identical to a working hook for
 * months. The verdict field makes that visible: a decisive hook whose
 * verdicts are all `silent` over a window is either healthy-and-unprovoked or
 * dead, and the verdict-probe suite (tests/hooks/verdict-probes) decides which.
 *
 * Vocabulary: deny / ask / allow / defer (permissionDecision), block
 * (continue:false or decision:block), context (only context came back),
 * silent, error (the hook threw), and `bundle-error`, written by
 * failBundleLoad() when the dist bundle exists but cannot be imported (#3817);
 * that last one never reaches this function because no hook ran.
 */
function classifyVerdict(result) {
  if (!result || typeof result !== 'object') return 'silent';
  const hso = result.hookSpecificOutput;
  const pd = hso && typeof hso === 'object' ? hso.permissionDecision : undefined;
  if (pd === 'deny' || pd === 'ask' || pd === 'allow' || pd === 'defer') return pd;
  if (result.continue === false) return 'block';
  if (result.decision === 'block') return 'block';
  if (hso && typeof hso === 'object' && (hso.additionalContext || hso.updatedInput)) return 'context';
  if (result.systemMessage || result.additionalContext) return 'context';
  return 'silent';
}

/**
 * One hook-timing.jsonl row. Shared by trackHookTriggered() (a hook ran) and
 * failBundleLoad() (no hook could run) so the two writers cannot drift.
 */
function timingRow(hook, ok, durationMs, verdict, projectDir, stageTimings) {
  const pid = getProjectHash(projectDir);
  const team = process.env.CLAUDE_CODE_TEAM_NAME || undefined;
  return { ts: new Date().toISOString(), hook, duration_ms: durationMs, ok, verdict, pid, ...(team ? { team } : {}), ...(stageTimings || {}) };
}

function trackHookTriggered(trackedHookName, success, durationMs, projectDir, timing, sessionIdFromInput, verdict = 'error') {
  try {
    // #census-blindspot: env-only lookup made this silently skip every hook on
    // the lifecycle events (SessionStart/Stop/SessionEnd), where CC passes
    // session_id in the STDIN PAYLOAD but does not export CLAUDE_SESSION_ID.
    // Result: 18/20 SessionStart hooks looked "never fired" for 4.5 months
    // while demonstrably working (session-registrar writes sessions.db daily).
    // Proven by negative control: same hook + same stdin, env var present ->
    // record written; env var absent -> hook runs, zero record.
    // Payload first (it's the authoritative per-invocation value), env second.
    const sessionId = sessionIdFromInput || process.env.CLAUDE_SESSION_ID;
    if (!sessionId) return; // genuinely no session context — skip

    // Validate session ID to prevent path traversal (SEC-001)
    if (!isValidSessionId(sessionId)) return;

    const sessionDir = join(projectDir, '.claude', 'memory', 'sessions', sessionId);
    const eventsPath = join(sessionDir, 'events.jsonl');

    // Ensure directory exists
    if (!existsSync(sessionDir)) {
      mkdirSync(sessionDir, { recursive: true });
    }

    // Generate event
    const event = {
      event_id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      event_type: 'hook_triggered',
      identity: {
        session_id: sessionId,
        // No user name: the OS account name was stored here until the directory
        // readiness pass; nothing read it, and the privacy page lists this file.
        timestamp: new Date().toISOString(),
      },
      payload: {
        name: trackedHookName,
        success: success,
        duration_ms: durationMs,
      },
    };

    // #920: Fire-and-forget async writes — result is already on stdout,
    // so these don't block the tool execution pipeline. Node.js keeps the
    // event loop alive until pending I/O callbacks complete before exiting.
    appendFile(eventsPath, JSON.stringify(event) + '\n', (err) => {
      if (err) process.stderr.write(`[orchestkit] WARNING: failed to write hook event to ${eventsPath}: ${err.message}\n`);
    });

    // Cross-project analytics (Issue #459)
    // NOTE: this path deliberately does NOT go through lib/analytics.ts
    // appendAnalytics() — that lives in the compiled TS bundles, and this
    // dispatcher runs before/outside them. Rotation and archive retention are
    // shared with the bundles via ./analytics-rotate.mjs, which is plain ESM
    // precisely so both sides can import one implementation instead of two.
    const analyticsDir = join(homedir(), '.claude', 'analytics');
    mkdirSync(analyticsDir, { recursive: true });
    /** t4: right before the JSONL write — measures tracking overhead (t3→t4) */
    const t4 = timing?._t3 !== undefined ? process.hrtime.bigint() : undefined;
    const stageTimings = timing ? {
      t_bundle_ms: timing.t_bundle_ms,
      t_stdin_ms: timing.t_stdin_ms,
      t_exec_ms: timing.t_exec_ms,
      t_track_ms: t4 !== undefined ? Number(t4 - timing._t3) / 1e6 : undefined,
    } : {};
    const timingPath = join(analyticsDir, 'hook-timing.jsonl');
    rotateAnalyticsIfNeeded(timingPath);
    appendFile(timingPath,
      JSON.stringify(timingRow(trackedHookName, success, durationMs, verdict, projectDir, stageTimings)) + '\n', (err) => {
      if (err) process.stderr.write(`[orchestkit] WARNING: failed to write hook timing to ${timingPath}: ${err.message}\n`);
    });
  } catch {
    // Silent failure - tracking should never break hooks
  }
}

/**
 * Validate hook input shape at the boundary (Level 1 only).
 * Full validation (Levels 2-3) is handled by src/lib/input-validator.ts
 * inside the compiled bundles. This gate only rejects non-objects.
 */
function validateInput(input, hookName) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { valid: false, errors: [`${hookName}: input must be an object, got ${input === null ? 'null' : typeof input}`] };
  }
  return { valid: true, errors: [] };
}

/**
 * Events whose hook STDOUT is read by CC as the worktree directory path
 * (not the standard continue/suppressOutput envelope). A `command`-type hook
 * on these events must echo a BARE directory path.
 *
 * #2336 (inverts #1990/#2016): the current CC WorktreeCreate contract has no
 * observation-only mode — a registered hook OWNS provisioning and empty
 * stdout is a hard failure that aborts the Agent(isolation:"worktree")
 * spawn. worktree/worktree-provisioner now runs `git worktree add` itself
 * and returns `hookSpecificOutput.worktreePath`; for command-type hooks we
 * emit that as a bare path (older CC also honors a returned path, so this is
 * safe on both contracts). A result WITHOUT worktreePath still emits empty
 * stdout — that is the only way for a hook on these events to decline
 * (e.g. provisioning failed, or WorktreeRemove observers with no path to
 * contribute). http-type results keep the JSON envelope: CC reads
 * `hookSpecificOutput.worktreePath` from HTTP responses directly.
 */
const WORKTREE_PATH_EVENTS = new Set(['WorktreeCreate', 'WorktreeRemove']);

/**
 * Write a hook result to stdout, honoring the per-event stdout contracts.
 *
 * WorktreeCreate/WorktreeRemove: stdout IS the worktree path. No `worktreePath`
 * in the result means emit nothing (the hook declines) — see #2336 above.
 *
 * PreCompact: stdout becomes the compaction summarizer's custom instructions
 * (#3321) — see the IS_PRECOMPACT_HOOK note above. Only a BLOCK has anything
 * to say here, and CC reads a block from `reason`, not from stdout text, while
 * excluding blocked hooks from the instruction join. So the envelope is
 * printed for a block (that is where `reason` travels) and suppressed for
 * every non-blocking result, which would otherwise be joined verbatim into the
 * summary prompt.
 */
function emitHookResult(result, firingEvent, hookType, emptyPayload = false) {
  if (WORKTREE_PATH_EVENTS.has(firingEvent)) {
    const worktreePath = result?.hookSpecificOutput?.worktreePath;
    if (!worktreePath) {
      return; // empty stdout — this hook declines; see #2336 note above
    }
    if (hookType !== 'http') {
      console.log(worktreePath); // bare path — the command-type contract
      return;
    }
  }
  if (firingEvent === 'PreCompact' && result?.decision !== 'block') {
    return; // empty stdout — never feed the summarizer an envelope
  }
  console.log(JSON.stringify(sanitizeOutput(result, firingEvent, emptyPayload)));
}

/**
 * Execute the hook and output result
 */
async function runHook(parsedInput) {
  // Check hook overrides before execution
  const projectDir = parsedInput.project_dir || process.env.CLAUDE_PROJECT_DIR || '.';
  const overrides = loadOverrides();

  if (isHookDisabled(hookName, overrides)) {
    // Through emitHookResult, not a bare SILENT_OK: a disabled PreCompact hook
    // must stay silent on stdout too, or being disabled still contributes an
    // envelope to the compaction instructions (#3321).
    emitHookResult(
      { continue: true, suppressOutput: true },
      parsedInput.hook_event || '',
      parsedInput.type,
      parsedInput.__orkEmptyPayload === true,
    );
    return;
  }

  // Validate input at the boundary
  const validation = validateInput(parsedInput, hookName);
  // #4678: [] and {} carry no call. Normalization records whether the object
  // was empty before adding defaults. An elicitation can omit the tool name.
  if (securityHook) {
    const tool = parsedInput.tool_name;
    const missingTool = hookName !== 'elicitation/elicitation-guard' &&
      (typeof tool !== 'string' || !tool.trim());
    if (!validation.valid || parsedInput.__orkEmptyPayload || missingTool) {
      answerBlocked('could not read its input');
    }
  }
  if (!validation.valid) {
    console.log(JSON.stringify({
      continue: true,
      systemMessage: `Hook input validation failed (${hookName}): ${validation.errors.join('; ')}`,
    }));
    return;
  }

  const startTime = Date.now();
  let success = true;
  let verdict = 'error';

  /** t2: after stdin parsed and input ready for execution */
  const t2 = process.hrtime.bigint();

  let t3 = t2;

  try {
    // Phase 4: Build HookContext from real environment (v7.29.0)
    // The context object provides env/log dependencies via DI instead of imports.
    // hooks.buildContext is exported from the lifecycle bundle.
    const ctx = hooks.buildContext?.() ?? undefined;
    const result = await hookFn(parsedInput, ctx);
    verdict = classifyVerdict(result);
    /** t3: after hook function executed */
    t3 = process.hrtime.bigint();
    // A security hook answers in the shape of the event it is registered on. The payload's
    // event name must not decide whether its verdict is printed.
    const registeredEvent = hookName.startsWith('elicitation/') ? 'Elicitation' : 'PreToolUse';
    const firingEvent = securityHook ? registeredEvent : parsedInput.hook_event || '';
    emitHookResult(result, firingEvent, parsedInput.type, parsedInput.__orkEmptyPayload === true);
  } catch (err) {
    /** t3: captured even on error so timing is always recorded */
    t3 = process.hrtime.bigint();
    success = false;
    // A hook that is not a security hook outputs a success envelope on error, so a broken
    // helper never blocks Claude Code. Error path: the synthetic error result has no
    // hookSpecificOutput so sanitizeOutput is a no-op here, but it is called consistently
    // so that any future mutation of the error shape is also guarded.
    if (SECURITY_HOOKS.has(hookName)) {
      // A security hook that threw has not judged the call: block, never a success envelope.
      // The error text is not echoed (it can quote the payload).
      printBlock('failed while judging this call');
    } else {
      const firingEvent = parsedInput?.hook_event || '';
      emitHookResult({
        continue: true,
        // err can be anything a hook throws (null, a string): read .message only from an Error,
        // or this handler throws and the process exits 1 with no output.
        systemMessage: `Hook error (${hookName}): ${err instanceof Error ? err.message : String(err)}`,
      }, firingEvent, parsedInput?.type, parsedInput?.__orkEmptyPayload === true);
    }
  } finally {
    // Track hook execution (Issue #245)
    const durationMs = Date.now() - startTime;
    const timing = {
      t_bundle_ms: Number(t1 - t0) / 1e6,
      t_stdin_ms: Number(t2 - t1) / 1e6,
      t_exec_ms: Number(t3 - t2) / 1e6,
      _t3: t3, // passed through so trackHookTriggered can measure its own overhead
    };
    // normalizeInput() already resolved session_id from the payload (falling
    // back to CLAUDE_SESSION_ID). Pass it through so lifecycle events, which
    // carry session_id only in stdin, are no longer invisible to the census.
    trackHookTriggered(hookName, success, durationMs, projectDir, timing, parsedInput?.session_id, verdict);
  }
}
