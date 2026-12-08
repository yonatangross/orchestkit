import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Negative control for the manifest-to-bundle gate: a handler the manifest
// registers and the bundle lacks must fail, and a complete bundle must pass.

const SCRIPT = join(__dirname, '../../../scripts/check-committed-bundles.mjs');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bundle-check.'));
  mkdirSync(join(dir, 'dist'));
  const hook = (id: string) => ({ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs', id] }] });
  writeFileSync(join(dir, 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [hook('pretool/guards')], Elicitation: [hook('elicitation/elicitation-guard')] } }));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = () => spawnSync('node', [SCRIPT, dir], { encoding: 'utf8' });

describe('check-committed-bundles', () => {
  it('fails when the bundle lacks a registered handler, and names it', () => {
    writeFileSync(join(dir, 'dist', 'pretool.mjs'), 'export const hooks = { "elicitation/elicitation-guard": () => ({}) };\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no handler for pretool/guards');
  });

  it('fails when the bundle file is missing', () => {
    expect(run().status).toBe(1);
  });

  it('passes when every registered handler is in the bundle', () => {
    writeFileSync(join(dir, 'dist', 'pretool.mjs'), 'export const hooks = { "pretool/guards": () => ({}), "elicitation/elicitation-guard": () => ({}) };\n');
    expect(run().status).toBe(0);
  });

  it('fails on a manifest with no handlers rather than passing on nothing', () => {
    writeFileSync(join(dir, 'hooks.json'), JSON.stringify({ hooks: {} }));
    expect(run().status).toBe(1);
  });
});
