import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Negative control for the manifest-to-bundle gate: a handler the manifest
// registers and the bundle lacks must fail, and a complete bundle must pass.

const SCRIPT = join(__dirname, '../../../scripts/check-committed-bundles.mjs');

let base: string;
let dir: string;
beforeEach(() => {
  // <base>/hooks holds hooks.json and dist; <base>/skills holds skill frontmatter, as in plugins/ork.
  base = mkdtempSync(join(tmpdir(), 'bundle-check.'));
  dir = join(base, 'hooks');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  const hook = (id: string) => ({ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs', id] }] });
  writeFileSync(join(dir, 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [hook('pretool/guards')], Elicitation: [hook('elicitation/elicitation-guard')] } }));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const run = () => spawnSync('node', [SCRIPT, dir], { encoding: 'utf8' });

describe('check-committed-bundles', () => {
  it('fails when the bundle lacks a registered handler, and names it', () => {
    writeFileSync(join(dir, 'dist', 'pretool.mjs'), 'export const hooks = { "elicitation/elicitation-guard": () => ({}) };\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no handler for pretool/guards');
  });

  it('fails when a skill frontmatter handler is missing from the bundle', () => {
    mkdirSync(join(base, 'skills', 'x'), { recursive: true });
    writeFileSync(
      join(base, 'skills', 'x', 'SKILL.md'),
      '---\nname: x\nhooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: "${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs skill/review-post-gate"\n---\nbody\n',
    );
    writeFileSync(join(dir, 'dist', 'pretool.mjs'), 'export const hooks = { "pretool/guards": () => ({}), "elicitation/elicitation-guard": () => ({}) };\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no handler for skill/review-post-gate');
    writeFileSync(join(dir, 'dist', 'pretool.mjs'), 'export const hooks = { "pretool/guards": () => ({}), "elicitation/elicitation-guard": () => ({}), "skill/review-post-gate": () => ({}) };\n');
    expect(run().status).toBe(0);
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

  it('only exports on import: it runs no check and does not exit the importer', () => {
    const code = `const m = await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log('after import', typeof m.handlerIds, typeof m.skillHandlerIds);`;
    const r = spawnSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' });
    expect(r.stdout).toBe('after import function function\n');
    expect(r.status).toBe(0);
  });

  it('still checks when run through a symlinked path', () => {
    const link = join(base, 'linked-check.mjs');
    symlinkSync(SCRIPT, link);
    writeFileSync(join(dir, 'dist', 'pretool.mjs'), 'export const hooks = {};\n');
    const r = spawnSync('node', [link, dir], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no handler for pretool/guards');
  });

  it('fails loud when it cannot tell whether it was run, instead of skipping the check', () => {
    // `node -e` leaves the first extra argument in argv[1]; one that does not exist cannot be resolved.
    const code = `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log('imported');`;
    const r = spawnSync('node', ['--input-type=module', '-e', code, join(base, 'no-such-file')], { encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('cannot tell whether to run');
  });

  it('reports an unreadable manifest in one line and exits 1', () => {
    rmSync(join(dir, 'hooks.json'));
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/^FAIL check-committed-bundles: .*hooks\.json/);
  });

  describe('skill.mjs next to pretool.mjs', () => {
    const GATE = 'skill/review-post-gate';
    const guards = '"pretool/guards": () => ({}), "elicitation/elicitation-guard": () => ({})';
    beforeEach(() => {
      mkdirSync(join(base, 'skills', 'x'), { recursive: true });
      writeFileSync(
        join(base, 'skills', 'x', 'SKILL.md'),
        `---\nname: x\nhooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: "\${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs ${GATE}"\n---\nbody\n`,
      );
    });
    const id = (hex: string) => `// ork-build-id: ${hex.repeat(16)}\n`;

    it('I. reads the gate from skill.mjs when present, not from pretool.mjs', () => {
      writeFileSync(join(dir, 'dist', 'pretool.mjs'), `export const hooks = { ${guards}, "${GATE}": () => ({}) };\n`);
      writeFileSync(join(dir, 'dist', 'skill.mjs'), 'export const hooks = {};\n');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`skill.mjs: no handler for ${GATE}`);
      writeFileSync(join(dir, 'dist', 'skill.mjs'), `export const hooks = { "${GATE}": () => ({}) };\n`);
      expect(run().status).toBe(0);
    });

    it('J. fails on a broken skill.mjs next to an old pretool.mjs that has the gate', () => {
      writeFileSync(join(dir, 'dist', 'pretool.mjs'), `export const hooks = { ${guards}, "${GATE}": () => ({}) };\n`);
      writeFileSync(join(dir, 'dist', 'skill.mjs'), 'throw new Error("boom");\n');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('boom');
    });

    it('K. fails when skill.mjs and pretool.mjs carry different build ids, passes on one id', () => {
      writeFileSync(join(dir, 'dist', 'pretool.mjs'), `${id('a')}export const hooks = { ${guards} };\n`);
      writeFileSync(join(dir, 'dist', 'skill.mjs'), `${id('b')}export const hooks = { "${GATE}": () => ({}) };\n`);
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`bundles for ${GATE} come from different builds`);
      writeFileSync(join(dir, 'dist', 'skill.mjs'), `${id('a')}export const hooks = { "${GATE}": () => ({}) };\n`);
      expect(run().status).toBe(0);
    });
  });
});
