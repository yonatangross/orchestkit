/**
 * bin/project-dir.mjs (#5614): hook state must not land in the shell's cwd.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { projectDirFromCwd } from '../../../bin/project-dir.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'ork-projdir-')));
const dir = (...parts: string[]) => {
  const d = join(base, ...parts);
  mkdirSync(d, { recursive: true });
  return d;
};

const repo = dir('repo');
dir('repo', '.git');
const nested = dir('repo', 'src', 'skills');
const worktree = dir('repo', '.worktrees', 'x');
writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
const inWorktree = dir('repo', '.worktrees', 'x', 'src');
const subProject = dir('repo', 'packages', 'app');
const inSubProject = dir('repo', 'packages', 'app', 'lib');
const plain = dir('plain', 'a', 'b');
const home = dir('home');
dir('home', '.git');
const underHome = dir('home', 'notes');

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('projectDirFromCwd', () => {
  it('resolves a nested cwd to the project root', () => {
    expect(projectDirFromCwd(nested, repo)).toBe(repo);
  });

  it('resolves a nested cwd to the git top level with no CLAUDE_PROJECT_DIR', () => {
    expect(projectDirFromCwd(nested, undefined)).toBe(repo);
  });

  it('keeps a linked worktree as its own project', () => {
    expect(projectDirFromCwd(inWorktree, repo)).toBe(worktree);
  });

  it('never walks above CLAUDE_PROJECT_DIR', () => {
    expect(projectDirFromCwd(inSubProject, subProject)).toBe(subProject);
  });

  it('keeps cwd when there is no repo and no project dir above it', () => {
    expect(projectDirFromCwd(plain, repo)).toBe(plain);
  });

  it('does not widen a cwd outside CLAUDE_PROJECT_DIR to another repo root', () => {
    expect(projectDirFromCwd(nested, subProject)).toBe(nested);
  });

  it('does not widen to a repo at the home directory', () => {
    expect(projectDirFromCwd(underHome, undefined, home)).toBe(underHome);
  });

  it('leaves a relative cwd alone', () => {
    expect(projectDirFromCwd('.', repo)).toBe('.');
  });
});

describe('run-hook.mjs hands hooks the project root, not the nested cwd', () => {
  it('writes nothing under the nested cwd', () => {
    const binSrc = join(__dirname, '../../../bin');
    const runnerBin = dir('runner', 'bin');
    for (const f of ['run-hook.mjs', 'output-guard.mjs', 'analytics-rotate.mjs', 'project-dir.mjs', 'normalize-input.mjs', 'bundle-map.mjs', 'cc-output-keys.generated.mjs']) {
      copyFileSync(join(binSrc, f), join(runnerBin, f));
    }
    // A stand-in state writer: it writes where the real ones do.
    writeFileSync(
      join(dir('runner', 'dist'), 'posttool.mjs'),
      `import { mkdirSync } from 'node:fs';
export const hooks = { 'posttool/probe': (input) => {
  mkdirSync(input.project_dir + '/.claude/state', { recursive: true });
  return { continue: true, suppressOutput: true };
} };
`,
    );
    const r = spawnSync('node', [join(runnerBin, 'run-hook.mjs'), 'posttool/probe'], {
      input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's', cwd: nested }),
      env: { ...process.env, HOME: dir('runner', 'home'), CLAUDE_PROJECT_DIR: repo },
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(r.status).toBe(0);
    expect(existsSync(join(repo, '.claude', 'state'))).toBe(true);
    expect(existsSync(join(nested, '.claude'))).toBe(false);
  }, 20000);
});
