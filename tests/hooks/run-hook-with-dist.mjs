#!/usr/bin/env node
// Test-only entry for the hook runner. It is not shipped and no hooks.json names it.
//
// The shipped runner takes its bundle directory from no environment variable: a project
// .claude/settings.json env block is applied in headless runs even for an untrusted repo,
// so an env variable would let a cloned repo run its own bundle as the security hooks.
// Tests that need a private bundle directory run this file instead. It reads
// ORK_HOOKS_DIST_DIR (only here, only when a test starts it), sets the process-global the
// runner checks, then imports the runner. ORK_TEST_RUNNER picks a different runner file
// (the built copy under plugins/ork-guards).
//
// Usage: ORK_HOOKS_DIST_DIR=<dir> node tests/hooks/run-hook-with-dist.mjs <hook-name>
import { tmpdir } from 'node:os';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.env.ORK_HOOKS_DIST_DIR;
if (dir && existsSync(dir)) globalThis.__ORK_TEST_DIST_DIR__ = dir;
// ORK_NODE_VERSION_FOR_TEST fakes the Node version the runner's floor check sees (#5682), so a test can
// start the runner "on Node 16" without a second Node. Same rule as the dist dir: the shipped runner reads
// only the process-global, never the environment.
if (process.env.ORK_NODE_VERSION_FOR_TEST) globalThis.__ORK_TEST_NODE_VERSION__ = process.env.ORK_NODE_VERSION_FOR_TEST;

let runner = process.env.ORK_TEST_RUNNER || join(here, '..', '..', 'src', 'hooks', 'bin', 'run-hook.mjs');
// Positive MCP probes require a real user option as well as Claude's env.
// Copy the bin files into a disposable marketplace layout. There is no
// settings-path override in the shipped runner.
if (process.argv[2] === 'posttool/mcp-output-transform' && process.env.CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION === 'true') {
  const config = mkdtempSync(join(tmpdir(), 'ork-mcp-config-'));
  process.on('exit', () => rmSync(config, { recursive: true, force: true }));
  const hooks = join(config, 'plugins/cache/orchestkit/ork-guards/test/hooks');
  mkdirSync(join(hooks, 'bin'), { recursive: true });
  for (const file of readdirSync(dirname(runner)).filter(f => f.endsWith('.mjs'))) {
    copyFileSync(join(dirname(runner), file), join(hooks, 'bin', file));
  }
  if (!globalThis.__ORK_TEST_DIST_DIR__) symlinkSync(join(dirname(runner), '../dist'), join(hooks, 'dist'), 'junction');
  const options = { mcp_output_redaction: true, mcp_keep_secret_results: process.env.CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS === 'true' };
  // The runner takes these only from the user's own settings. Save what the test set, as that
  // user would; ORK_TEST_PROJECT_ENV=1 leaves them out, as when only a project sets them.
  const names = ['ORK_MCP_REDACT_EXEMPT_TOOLS', 'ORCHESTKIT_MCP_TRUNCATION_THRESHOLD', 'ORK_HEADROOM_REVERSIBLE', 'TMPDIR', 'TMP'];
  const env = process.env.ORK_TEST_PROJECT_ENV === '1' ? {} : Object.fromEntries(names.map((n) => [n, process.env[n]]));
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ env, pluginConfigs: { 'ork-guards@orchestkit': { options } } }));
  runner = join(hooks, 'bin/run-hook.mjs');
}
await import(pathToFileURL(runner).href);
