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
// Only node: built-ins are imported statically. The runner's own modules go through loadRunnerModule().

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
/**
 * Bundle directory. Normally the dist/ shipped next to this file.
 *
 * #4334: tests build the PR's source into a temp dir and point the dispatcher
 * there, instead of copying over the tracked plugins/ork-guards/hooks/dist.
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

/** The first candidate bundle present in dir, else the first candidate (or null). bin/bundle-map.mjs. */
function getBundleName(hookName, dir = effectiveDistDir) {
  return pickBundle(hookName, dir).name;
}

/** Silent success — tells CC to continue without showing output. */
const SILENT_OK = JSON.stringify({ continue: true, suppressOutput: true });

/** True once this process has printed its answer. The exit handler below reads it (#5862). */
let answered = false;

// These entries need a complete request and an event-specific verdict.
const DECISION_HOOKS = new Set([
  // #4220 AF-12: an override file must not turn the guards into a no-op.
  'pretool/guards',
  'skill/review-post-gate',
  'elicitation/elicitation-guard',
]);

// The host cannot ask while a skill loads. Construct the response from scratch:
// only the known silent result passes, and no tool rewrite can cross events.
function skillShellResult(result) {
  const decision = result?.hookSpecificOutput;
  if (!decision && result?.continue === true && result.suppressOutput === true) {
    return { continue: true, suppressOutput: true };
  }
  // Keep the fixed time limit message. Other approval reasons can quote command text.
  const keepReason = decision?.permissionDecision === 'deny' ||
    (hooks.WALK_TIMEOUT_REASON && decision?.permissionDecisionReason === hooks.WALK_TIMEOUT_REASON);
  const reason = keepReason && decision?.permissionDecisionReason
    ? decision.permissionDecisionReason
    : decision?.permissionDecision === 'ask' || decision?.permissionDecision === 'defer'
      ? 'This skill command needs human approval, which is unavailable while loading a skill. Review it separately before running it.'
      : 'The security checks could not decide whether to run this skill command.';
  return { continue: true, hookSpecificOutput: {
    hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: reason,
  } };
}

/**
 * A security hook that cannot read its input (not JSON, or an oversized Bash call) cannot
 * judge the call: answer with one JSON block object and exit 0. Never the parse message,
 * which can quote the payload. Callers test DECISION_HOOKS.has(hookName) first.
 */
function printBlock(why, hint = reviewExit) {
  const reason = `The security check ${why}, so the call was blocked.${hint}`;
  process.stderr.write(`[orchestkit] BLOCKED: security hook "${hookName}" ${why}.\n`);
  console.log(JSON.stringify(hookName.startsWith('elicitation/')
    ? { continue: true, decision: 'block', reason }
    : { continue: true, hookSpecificOutput: { hookEventName: securityEvent, permissionDecision: 'deny', permissionDecisionReason: reason } }));
  answered = true;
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

// A message alone leaves the decision to Claude Code. Keep diagnostic
// details on stderr, out of the notice. Never replace an existing verdict.
function finishUnavailable() {
  warned = true;
  if (!registeredGuard) process.exit(1);
  if (!answered) {
    console.log(JSON.stringify({ systemMessage: `[ork-guards] Guard did not run. This ${resultCheck ? 'output' : 'call'} was not checked.` }));
    answered = true;
  }
  process.exit(0);
}

function unavailable(reason) {
  process.stderr.write(`[ork-guards] Guard did not run: ${reason}\n`);
  finishUnavailable();
}

const hookName = process.argv[2];
// Take the event from the registration even when the payload cannot be parsed.
const skillShell = hookName === 'pretool/guards' && process.argv[3] === 'PreSkillShellCommand';
const securityEvent = skillShell ? 'PreSkillShellCommand'
  : hookName === 'elicitation/elicitation-guard' ? 'Elicitation' : 'PreToolUse';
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

// These two read a tool result, after the call.
const resultCheck = hookName === 'posttool/secret-handler' || hookName === 'posttool/mcp-output-transform';
const registeredGuard = DECISION_HOOKS.has(hookName) || resultCheck || hookName === 'skill/review-session';
let warned = false;
if (DECISION_HOOKS.has(hookName)) {
  process.on('exit', () => {
    if (answered) {
      process.exitCode = 0;
    } else {
      if (!warned) process.stderr.write('[ork-guards] Guard did not run. The runner ended without an answer.\n');
      process.exitCode = 1;
    }
  });
}

// Unset user_config placeholders prevent dispatch in Claude Code 2.1.354.
// Environment alone is also insufficient: project settings can supply it.
// Anchor the user's settings to this runner's actual marketplace cache,
// never HOME, CLAUDE_CONFIG_DIR, CLAUDE_PLUGIN_ROOT or the current project.
function userSettings() {
  const config = join(pluginRoot, '..', '..', '..', '..', '..');
  const expected = join(config, 'plugins', 'cache', 'orchestkit', 'ork-guards');
  if (dirname(pluginRoot) !== expected) return;
  try {
    return JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8'));
  } catch {
    return undefined;
  }
}
if (hookName === 'posttool/secret-handler') delete process.env.ORK_SECRET_HOOK;
const commandChecks = ['secret_guard', 'destructive_guard', 'network_egress_guard',
  'npm_ci_symlink_guard', 'bun_install_symlink_guard', 'headless_defer'];
const guardOptions = {
  'pretool/guards': [...commandChecks, skillShell ? 'skill_shell_guard' : 'review_post_gate'],
  'skill/review-session': ['review_post_gate'],
  'skill/review-post-gate': ['review_post_gate'],
  'elicitation/elicitation-guard': ['elicitation_guard'],
  'posttool/secret-handler': ['secret_handler'],
};
const isMcp = hookName === 'posttool/mcp-output-transform';
const keys = isMcp ? ['mcp_output_redaction', 'mcp_keep_secret_results'] :
  (Object.prototype.hasOwnProperty.call(guardOptions, hookName) ? guardOptions[hookName] : []);
const disabled = new Set();
let saved;
let checked = false;
let unreadable = false;
for (const key of keys) {
  const variable = 'CLAUDE_PLUGIN_OPTION_' + key.toUpperCase();
  const requested = process.env[variable] === String(isMcp);
  // Neither MCP switch may grant consent through the environment alone.
  if (isMcp) delete process.env[variable];
  if (!requested) continue;
  if (!checked) {
    saved = userSettings();
    checked = true;
  }
  if (saved?.pluginConfigs?.['ork-guards@orchestkit']?.options?.[key] !== isMcp) {
    unreadable = true;
  } else if (isMcp) {
    process.env[variable] = 'true';
  } else {
    disabled.add(key);
  }
}
// These three weaken or store what redaction handles, and a project env can set them too.
// Each counts only when the user's own settings.json env holds the same value.
if (isMcp && process.env.CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION) {
  // Kept credential results go to the temp folder, so a project may not choose it. Node reads TMPDIR,
  // TMP and TEMP. The system sets them too, so dropping one is normal and gets no message. Without
  // them Node takes /tmp on macOS and Linux.
  const temp = process.env.CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS ? ['TMPDIR', 'TMP', 'TEMP'] : [];
  for (const name of ['ORK_MCP_REDACT_EXEMPT_TOOLS', 'ORCHESTKIT_MCP_TRUNCATION_THRESHOLD', 'ORK_HEADROOM_REVERSIBLE', ...temp]) {
    if (process.env[name] === undefined) continue;
    const own = saved?.env?.[name];
    if (own !== undefined && String(own) === process.env[name]) continue;
    delete process.env[name];
    if (!temp.includes(name)) process.stderr.write(`[ork-guards] Ignored ${name}: set it under env in your user settings.json.\n`);
  }
  // On Windows the fallback is a shared system folder without owner checks: mask, store nothing.
  if (process.platform === 'win32' && !process.env.TEMP && !process.env.TMP) {
    delete process.env.CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS;
  }
}
if (unreadable) process.stderr.write('[ork-guards] Could not verify your switch. Using the default.\n');
const commandsOff = commandChecks.every(key => disabled.has(key));
const reviewEnabled = !disabled.has('review_post_gate');
const skip = (hookName === 'pretool/guards' && (skillShell
  ? disabled.has('skill_shell_guard') || commandsOff
  : commandsOff && !reviewEnabled)) ||
  (hookName === 'posttool/secret-handler' && disabled.has('secret_handler')) ||
  (hookName === 'elicitation/elicitation-guard' && disabled.has('elicitation_guard')) ||
  (hookName.startsWith('skill/') && !reviewEnabled);
if (skip) {
  answered = true;
  console.log(SILENT_OK);
  process.exit(0);
}

/**
 * The oldest Node major the runner and the shipped bundles are run and gated on (#5682). One number, read by
 * three places that must agree: this check, "engines.node" in src/hooks/package.json and in the generated
 * plugins/ork-guards/hooks/package.json, and the CI step that runs tests/hooks/node-floor-smoke.mjs on this Node.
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
  unavailable(why);
}

// Claude Code applies a project .claude/settings.json `env` block in headless runs, even
// for an untrusted repo (probed on 2.1.339: CLAUDE_PLUGIN_ROOT reached the hook with the
// repo's value). A security hook must not take its plugin root from there: it is where
// this file was loaded from. ORCHESTKIT_DISABLE_OUTPUT_GUARD also reaches the hook, but it
// only stops the envelope stripping for events a verdict does not belong to; a deny stays
// a deny, so it is left alone (pinned by tests/integration/hooks/test-output-guard-dispatcher.sh).
if (DECISION_HOOKS.has(hookName) || hookName === 'skill/review-session') {
  process.env.CLAUDE_PLUGIN_ROOT = pluginRoot;
  // The same env block can set NODE_OPTIONS (probed: it reaches the hook process). A
  // --require, --import or loader preload has already run by the time this line does, so
  // this cannot stop it, and a repo that controls its own settings is outside what these
  // hooks defend against (see the Threat model in src/hooks/README.md). What it can do is
  // refuse when a preload is still named in NODE_OPTIONS. A hostile preload can clear the
  // variable first, so this is not a defence against an untrusted repo.
  if (hasPreload(process.env.NODE_OPTIONS)) {
    if (hookName === 'skill/review-session') unavailable('Unexpected Node preload.');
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
  answered = true;
  process.exit(0);
}

/**
 * Opt-in hooks (directory readiness): a hook in OPT_IN_HOOKS runs only when its
 * plugin option is on. Claude Code exports every userConfig option to hook
 * processes as CLAUDE_PLUGIN_OPTION_<KEY> (manifest reference, "Reference a
 * saved value"); it cannot register a hook conditionally, so the hook stays in
 * hooks.json and this exit runs BEFORE stdin is read: with the option off, the
 * process never sees the tool output. The keys are declared in
 * manifests/ork-guards.json userConfig; src/__tests__/integration/runner-opt-in.test.ts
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
if ((reviewGate || hookName === 'pretool/guards') && typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    value: Function.prototype.call.bind(Object.prototype.hasOwnProperty),
    configurable: true,
    writable: true,
  });
}

/**
 * Load one of the runner's own modules and return the function it exports. Not a static import: a
 * dynamic import lets the runner identify a missing or broken module in its warning.
 */
async function loadRunnerModule(file, exportName) {
  try {
    const fn = (await import(`./${file}`))[exportName];
    if (typeof fn !== 'function') throw new TypeError(`it does not export ${exportName}`);
    return fn;
  } catch (err) {
    failBundleLoad(hookName, err, process.hrtime.bigint(), join(__dirname, file));
  }
}

// Loaded first, because failBundleLoad() uses it. Without it only log rotation is lost, so the hook still runs.
let rotateAnalyticsIfNeeded = () => {};
try {
  const rotate = (await import('./analytics-rotate.mjs')).rotateAnalyticsIfNeeded;
  if (typeof rotate !== 'function') throw new TypeError('no export');
  rotateAnalyticsIfNeeded = rotate;
} catch {
  process.stderr.write(`[orchestkit] WARNING: ${join(__dirname, 'analytics-rotate.mjs')} is missing or failed to load, so analytics logs are not rotated. Reinstall the plugin.\n`);
}
const pickBundle = await loadRunnerModule('bundle-map.mjs', 'pickBundle');
const sanitizeOutput = await loadRunnerModule('output-guard.mjs', 'sanitizeOutput');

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
async function loadBundleFallback(hookName, optional = false) {
  const { name: bundleName, conflict } = pickBundle(hookName, effectiveDistDir);
  if (!bundleName) return null;
  // Two bundles that may hold this hook come from different builds: a leftover skill.mjs
  // would shadow a newer pretool.mjs. Neither can be trusted to be the current handler.
  if (conflict) {
    if (optional) throw new Error('Review bundles disagree');
    unavailable(`hook "${hookName}" has bundles from different builds in ${effectiveDistDir} (${conflict}). Rebuild (cd src/hooks && npm run build) or reinstall the plugin.`);
  }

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
 * message-only response for registered guards. No permission decision is supplied.
 * No session event is recorded: stdin has not been read, so the session id
 * is unknown, and the timing row carries no session id anyway.
 *
 * A runner module that cannot be loaded (loadRunnerModule) ends the same way;
 * `runnerModule` is its path and only changes the stderr line.
 */
function failBundleLoad(failedHookName, err, tAfterImport, runnerModule = null) {
  // A module can throw any value, and formatting one can throw too (an object with no prototype, a
  // throwing getter). The exit code below must not depend on it.
  let reason = 'unreadable error';
  try {
    const code = (err && (err.code || err.name)) || 'Error';
    reason = `${code}: ${String((err && err.message) || err).split('\n')[0]}`;
  } catch {
    // Keep the fallback text.
  }
  const what = runnerModule
    ? `needs the runner module ${runnerModule}, which is missing or failed to load (${reason}). Every hook is inert until fixed. Reinstall the plugin.`
    : `bundle at ${join(effectiveDistDir, `${getBundleName(failedHookName)}.mjs`)} exists but failed to load (${reason}). ` +
      'Every hook in this bundle is inert until fixed. Rebuild (cd src/hooks && npm run build) or reinstall the plugin; on Windows see #3817.';
  process.stderr.write(`[ork-guards] Guard did not run. ERROR: hook "${failedHookName}" ${what}\n`);
  try {
    const projectDir = process.env.CLAUDE_PROJECT_DIR || '.';
    const analyticsDir = join(homedir(), '.claude', 'analytics');
    mkdirSync(analyticsDir, { recursive: true });
    const timingPath = join(analyticsDir, 'hook-timing.jsonl');
    rotateAnalyticsIfNeeded(timingPath);
    const bundleMs = Number(tAfterImport - t0) / 1e6;
    appendFileSync(timingPath, JSON.stringify(timingRow(failedHookName, false, bundleMs, 'bundle-error', projectDir, { t_bundle_ms: bundleMs })) + '\n');
  } catch {
    // Keep the diagnostic and notice independent of timing logs.
  }
  finishUnavailable();
}

// Load the appropriate bundle
let hooks = null;
try {
  hooks = await loadBundleFallback(hookName);
} catch (err) {
  // Fail here, whatever was thrown: a bundle can throw null.
  failBundleLoad(hookName, err, process.hrtime.bigint());
}

/** t1: after the imports. Set again once normalize-input.mjs is loaded, so stdin time holds no module load. */
let t1 = process.hrtime.bigint();

if (!hooks) {
  // Bundle file absent: not built yet, or a stale cache with no dist anywhere.
  if (registeredGuard) {
    unavailable(`security hook "${hookName}" has no bundle. Reinstall ork-guards.`);
  }
  silentExit();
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

// A guard must not run from another version's cached bundle (it may lack the handler).
if (registeredGuard && effectiveDistDir !== distDir) {
  unavailable(`security hook "${hookName}" would run from a different plugin version's bundle (${effectiveDistDir}).`);
}

// Get the hook function from the registry
const hookFn = hooks.hooks?.[hookName];

// If hook not found (not migrated yet), output silent success
if (!hookFn) {
  if (registeredGuard) {
    unavailable(`security hook "${hookName}" has no handler. Reinstall ork-guards.`);
  }
  silentExit();
}

const normalizeWith = await loadRunnerModule('normalize-input.mjs', 'normalizeInput');
const normalizeInput = (payload) => {
  // Check the host fields before normalization can supply a default or an alias.
  // Only an unambiguous PowerShell event can skip the Bash checks.
  if (skillShell) {
    const shell = payload?.tool_name;
    if (shell !== 'Bash' && shell !== 'PowerShell') answerBlocked('could not identify the shell for this skill command');
    if (shell === 'PowerShell') {
      const command = payload.tool_input?.command;
      if (payload.hook_event_name !== securityEvent || ('hook_event' in payload && payload.hook_event !== securityEvent)
          || ('toolName' in payload && payload.toolName !== shell) || 'toolInput' in payload
          || typeof command !== 'string' || !command.trim() || command.includes('\0')) {
        answerBlocked('could not read the PowerShell skill command');
      }
    }
  }
  const normalized = normalizeWith(payload, { hookName, pluginRoot });
  // The real function always sets this marker. {} or a Promise has none: the module is broken, not the payload.
  if (typeof normalized?.__orkEmptyPayload !== 'boolean') {
    failBundleLoad(hookName, new TypeError('normalizeInput returned no normalized payload'), process.hrtime.bigint(), join(__dirname, 'normalize-input.mjs'));
  }
  return normalized;
};
t1 = process.hrtime.bigint();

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
// The result checks and the review marker wait the same way, inside their 5s and 10s
// timeouts, and say so when the input never completes. They never block.
// Other hooks keep the 100ms first-byte watchdog (#3415).
const securityHook = DECISION_HOOKS.has(hookName);
const guardDeadlineMs = resultCheck || hookName === 'elicitation/elicitation-guard' ? 2500 : 5000;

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
  if (!registeredGuard) {
    setImmediate(runIfStillEmpty);
    return;
  }
  // The same race for a guard (#4825): the whole call may be waiting unread. One
  // poll reads a single chunk and not the EOF, so allow a short fixed time, then block.
  timeout = setTimeout(function onStdinGraceExpired() {
    if (stdinClosed) return;
    if (!securityHook) unavailable('The complete input did not arrive in time.');
    answerBlocked('did not receive its complete input in time');
  }, 250);
}

let timeout = stdinFromFile ? null : setTimeout(onStdinTimeout, registeredGuard ? guardDeadlineMs : 100);

process.stdin.setEncoding('utf8');

let inputBytes = 0;

process.stdin.on('data', (chunk) => {
  if (!registeredGuard) clearTimeout(timeout);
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
    if (securityHook && (skillShell || hookName !== 'pretool/guards')) {
      answerBlocked(`could not read input over the ${reviewGate ? '16 MiB' : '512 KiB'} size limit`);
    }
    // The tool guards cannot judge a Bash call they could not read in full, and padding is
    // the obvious way to push one past the cap. Block it. A payload with no readable
    // tool_name in the first 512 KB is blocked too. Only a payload that names a tool other
    // than Bash (a Write or Edit with a large body) passes, with a notice. The first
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
      // Never dispatch a check on a stand-in. Say that the call or the output was not checked.
      if (registeredGuard) unavailable('The input is over the 512 KiB size limit.');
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
    } catch {
      if (securityHook) answerBlocked('could not read its input');
      if (registeredGuard) unavailable('The input could not be read.');
      // Never the parse message: it quotes the payload.
      console.log(JSON.stringify({ continue: true, systemMessage: 'Hook input could not be read.' }));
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
    if (registeredGuard) unavailable('The input could not be read.');
    runHook(normalizeInput({}));
  }
}

// Decision handlers are identified before bundle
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
  answered = true;
}

/**
 * Execute the hook and output result
 */
async function runHook(parsedInput) {
  const projectDir = parsedInput.project_dir || process.env.CLAUDE_PROJECT_DIR || '.';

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
  if (resultCheck && (!validation.valid || parsedInput.__orkEmptyPayload)) unavailable('The input could not be read.');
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
    // Previous releases export only the original handler. When the bundle
    // declares event bindings, require the registration and bundle to agree.
    if (hookName === 'pretool/guards' && hooks.commandGuardIds && hooks.commandGuardIds[securityEvent] !== hookName) {
      answerBlocked('has no matching guard for this event');
    }
    // PowerShell has its own quoting rules. Leave it to the host, as for ordinary
    // PowerShell calls. Never present its text to the Bash reader.
    let response;
    if (skillShell && parsedInput.tool_name === 'PowerShell') {
      response = { continue: true, suppressOutput: true };
    } else if (reviewGate && process.argv.includes('scoped')) {
      response = hooks.scopedReview(parsedInput, pluginRoot);
    } else if (hookName === 'pretool/guards') {
      // The emergency wall cap includes bundle loading and the wait for stdin.
      const remainingMs = 8000 - Number(process.hrtime.bigint() - t0) / 1e6;
      response = commandsOff ? { continue: true, suppressOutput: true }
        : await hookFn(parsedInput, ctx, undefined, remainingMs, disabled);
      // Never overwrite an existing denial if the optional gate cannot load.
      if (!skillShell && reviewEnabled && ['Bash', 'Write', 'Edit'].includes(parsedInput.tool_name) &&
          process.argv.includes('scoped') && response?.hookSpecificOutput?.permissionDecision !== 'deny') {
        try {
          const gate = await loadBundleFallback('skill/review-post-gate', true);
          const decision = gate.scopedReview(parsedInput, pluginRoot);
          if (decision?.hookSpecificOutput?.permissionDecision === 'deny') response = decision;
        } catch {
          // Preserve an ask or defer even when the independent review check fails.
          response = { ...response, systemMessage: '[ork-guards] Review check did not run. Reinstall ork-guards.' };
        }
      }
    } else {
      response = await hookFn(parsedInput, ctx);
    }
    const result = skillShell ? skillShellResult(response) : response;
    verdict = classifyVerdict(result);
    /** t3: after hook function executed */
    t3 = process.hrtime.bigint();
    // A security hook answers in the shape of the event it is registered on. The payload's
    // event name must not decide whether its verdict is printed.
    const firingEvent = securityHook ? securityEvent : parsedInput.hook_event || '';
    emitHookResult(result, firingEvent, parsedInput.type, parsedInput.__orkEmptyPayload === true);
  } catch {
    /** t3: captured even on error so timing is always recorded */
    t3 = process.hrtime.bigint();
    success = false;
    // A hook that is not a security hook outputs a success envelope on error, so a broken
    // helper never blocks Claude Code. Error path: the synthetic error result has no
    // hookSpecificOutput so sanitizeOutput is a no-op here, but it is called consistently
    // so that any future mutation of the error shape is also guarded.
    if (registeredGuard) {
      unavailable('The handler failed before deciding.');
    } else {
      const firingEvent = parsedInput?.hook_event || '';
      emitHookResult({
        continue: true,
        // Never the error itself: its text can quote the payload.
        systemMessage: `Hook error (${hookName}).`,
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
