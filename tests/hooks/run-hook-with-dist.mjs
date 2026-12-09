#!/usr/bin/env node
// Test-only entry for the hook runner. It is not shipped and no hooks.json names it.
//
// The shipped runner takes its bundle directory from no environment variable: a project
// .claude/settings.json env block is applied in headless runs even for an untrusted repo,
// so an env variable would let a cloned repo run its own bundle as the security hooks.
// Tests that need a private bundle directory run this file instead. It reads
// ORK_HOOKS_DIST_DIR (only here, only when a test starts it), sets the process-global the
// runner checks, then imports the runner. ORK_TEST_RUNNER picks a different runner file
// (the built copy under plugins/ork).
//
// Usage: ORK_HOOKS_DIST_DIR=<dir> node tests/hooks/run-hook-with-dist.mjs <hook-name>
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.env.ORK_HOOKS_DIST_DIR;
if (dir && existsSync(dir)) globalThis.__ORK_TEST_DIST_DIR__ = dir;
// ORK_NODE_VERSION_FOR_TEST fakes the Node version the runner's floor check sees (#5682), so a test can
// start the runner "on Node 16" without a second Node. Same rule as the dist dir: the shipped runner reads
// only the process-global, never the environment.
if (process.env.ORK_NODE_VERSION_FOR_TEST) globalThis.__ORK_TEST_NODE_VERSION__ = process.env.ORK_NODE_VERSION_FOR_TEST;

const runner = process.env.ORK_TEST_RUNNER || join(here, '..', '..', 'src', 'hooks', 'bin', 'run-hook.mjs');
await import(pathToFileURL(runner).href);
