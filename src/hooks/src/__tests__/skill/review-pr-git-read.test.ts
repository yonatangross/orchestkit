/**
 * review-pr git-read.mjs (#5015): no git read the skill runs can start a
 * program from any git config scope or from the caller's environment.
 *
 * Every key class is planted for real in a temporary repository (local
 * config, a fake global config file, a fake system config file, or the
 * environment), naming a canary that writes a marker file. The wrapper read
 * must leave no marker and print the right output. Each test also has a
 * POSITIVE CONTROL: the same planted value with raw git does write the
 * marker, so a missing marker means the wrapper stopped it, not that the
 * probe was dead. Where no read makes git run the program, the control uses
 * the git command that does (commit for an editor, ls-remote for ssh,
 * credential fill for a helper), with the reason stated.
 *
 * Fixtures never touch the real tree: each repo, HOME, global and system
 * config lives under a fresh temp dir, every git call gets an environment
 * built here (no GIT_* from a git hook that runs this suite, no developer
 * ~/.gitconfig), and child_process is real, never mocked.
 *
 * ORK_GIT_READ_UNDER_TEST points the suite at another copy of the wrapper,
 * so a copy with a fix reverted can be shown to fail.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HookInput } from '../../types.js';
import { reviewPostGate, readOptIn, GIT_READ_FLAGS } from '../../skill/review-post-gate.js';
import { createTestContext } from '../fixtures/test-context.js';
import { realPath } from '../../lib/real-path.js';

const SRC = fileURLToPath(new URL('../../../../', import.meta.url));
const WRAPPER = process.env.ORK_GIT_READ_UNDER_TEST || join(SRC, 'skills/review-pr/scripts/git-read.mjs');
const GIT_PATH = process.env.PATH ?? '/usr/bin:/bin';
const TMP = realpathSync(tmpdir());

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'git-read-5015-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Fx {
  repo: string;
  home: string;
  marks: string;
  /** Local config only: no system file, an empty global file, this HOME. */
  env: Record<string, string>;
  canary: (name: string) => string;
  fired: () => string[];
  g: (args: string[], env?: Record<string, string>) => SpawnSyncReturns<string>;
}

/** A repo with two commits, a tracked f.txt and x.bin, and a clean env. */
function fixture(name = 'r'): Fx {
  const base = join(root, name);
  const repo = join(base, 'repo');
  const home = join(base, 'home');
  const marks = join(base, 'marks');
  for (const d of [repo, home, marks, join(base, 'bin')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.gitconfig'), '');
  // TMPDIR kept: git writes the temp files an external diff or textconv
  // reads there, and a sandbox may deny /tmp (a control that dies on that
  // never starts its program, so it would prove nothing).
  const env: Record<string, string> = { PATH: GIT_PATH, HOME: home, TMPDIR: TMP, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, '.gitconfig') };
  const g = (args: string[], extra: Record<string, string> = env) =>
    spawnSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env: extra, encoding: 'utf8' });
  const canary = (n: string) => {
    const p = join(base, 'bin', n);
    writeFileSync(p, `#!/bin/sh\ntouch "${marks}/${n}"\nif [ -n "$1" ] && [ -f "$1" ]; then cat "$1"; fi\nexit 0\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const fired = () => {
    const m = readdirSync(marks);
    for (const f of m) rmSync(join(marks, f));
    return m;
  };
  expect(g(['init', '-q']).status).toBe(0);
  writeFileSync(join(repo, 'f.txt'), 'one\n');
  writeFileSync(join(repo, 'x.bin'), 'bin one\n');
  writeFileSync(join(repo, '.gitattributes'), 'x.bin diff=evil filter=evil\n');
  expect(g(['add', '-A']).status).toBe(0);
  expect(g(['commit', '-q', '-m', 'first']).status).toBe(0);
  writeFileSync(join(repo, 'f.txt'), 'one\ntwo\n');
  writeFileSync(join(repo, 'x.bin'), 'bin two\n');
  expect(g(['commit', '-q', '-am', 'second']).status).toBe(0);
  return { repo, home, marks, env, canary, fired, g };
}

/** Run the wrapper in the fixture repo with the given caller env. */
function wr(fx: Fx, args: string[], env: Record<string, string> = fx.env): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [WRAPPER, ...args], { cwd: fx.repo, env, encoding: 'utf8' });
}

/** Make a tracked file stat-dirty (same bytes, new mtime) so a read refreshes it. */
let tick = Math.floor(Date.now() / 1000) + 1000;
function touchDirty(fx: Fx, file: string): void {
  tick += 10;
  utimesSync(join(fx.repo, file), tick, tick);
}

/** A config file body that names the canary under one key. */
const cfg = (section: string, key: string, value: string) => `[${section}]\n\t${key} = ${value}\n`;

type Scope = 'local' | 'global' | 'system';
/** Plant one key in one scope; returns the env that makes raw git read it. */
function plant(fx: Fx, scope: Scope, key: string, value: string): Record<string, string> {
  if (scope === 'local') {
    expect(fx.g(['config', key, value]).status).toBe(0);
    return fx.env;
  }
  const file = join(fx.home, scope === 'global' ? 'global.gitconfig' : 'system.gitconfig');
  const r = spawnSync('git', ['config', '--file', file, key, value], { env: fx.env, encoding: 'utf8' });
  expect(r.status).toBe(0);
  if (scope === 'global') return { ...fx.env, GIT_CONFIG_GLOBAL: file };
  const { GIT_CONFIG_NOSYSTEM: _off, ...rest } = fx.env;
  return { ...rest, GIT_CONFIG_SYSTEM: file };
}

const SCOPES: Scope[] = ['local', 'global', 'system'];

// Real git in real repos, three scopes per class: give each test room.
describe('#5015 key classes: the wrapper runs no planted program (each with a raw git positive control)', { timeout: 60_000 }, () => {
  test('core.fsmonitor (git status, git diff): local, global and system', () => {
    for (const scope of SCOPES) {
      const fx = fixture(`fsm-${scope}`);
      const env = plant(fx, scope, 'core.fsmonitor', fx.canary('fsmonitor'));
      fx.fired();
      fx.g(['status', '--short'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['fsmonitor']);
      const st = wr(fx, ['status', '--short'], env);
      expect(st.status, st.stderr).toBe(0);
      const d = wr(fx, ['diff', 'HEAD'], env);
      expect(d.status, d.stderr).toBe(0);
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('diff.external (git diff, show, log -p): local, global and system', () => {
    for (const scope of SCOPES) {
      const fx = fixture(`ext-${scope}`);
      writeFileSync(join(fx.repo, 'f.txt'), 'one\ntwo\nthree\n');
      const env = plant(fx, scope, 'diff.external', fx.canary('external'));
      fx.fired();
      fx.g(['diff'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['external']);
      const d = wr(fx, ['diff'], env);
      expect(d.status, d.stderr).toBe(0);
      expect(d.stdout).toContain('+three');
      expect(wr(fx, ['show', 'HEAD'], env).stdout).toContain('+two');
      expect(wr(fx, ['log', '-p', '-1'], env).stdout).toContain('+two');
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('diff.<driver>.textconv (diff, show, show of a blob, log -p, blame, grep): local, global and system', () => {
    for (const scope of SCOPES) {
      const fx = fixture(`tc-${scope}`);
      const env = plant(fx, scope, 'diff.evil.textconv', fx.canary('textconv'));
      fx.fired();
      fx.g(['show', 'HEAD', '--', 'x.bin'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['textconv']);
      const first = fx.g(['rev-parse', 'HEAD^']).stdout.trim();
      for (const args of [['diff', first, 'HEAD', '--', 'x.bin'], ['show', 'HEAD', '--', 'x.bin'], ['show', 'HEAD:x.bin'], ['log', '-p', '-1', '--', 'x.bin'], ['blame', 'x.bin'], ['grep', '-n', 'bin']]) {
        const r = wr(fx, args, env);
        expect(r.status, `${args.join(' ')}: ${r.stderr}`).toBe(0);
      }
      expect(wr(fx, ['show', 'HEAD:x.bin'], env).stdout).toBe('bin two\n');
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('diff.<driver>.command (git diff, show): local, global and system', () => {
    for (const scope of SCOPES) {
      const fx = fixture(`dc-${scope}`);
      const env = plant(fx, scope, 'diff.evil.command', fx.canary('drivercmd'));
      const first = fx.g(['rev-parse', 'HEAD^']).stdout.trim();
      fx.fired();
      // git diff runs a driver command by default; show and log only with --ext-diff.
      fx.g(['diff', first, 'HEAD', '--', 'x.bin'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['drivercmd']);
      const r = wr(fx, ['diff', first, 'HEAD', '--', 'x.bin'], env);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('+bin two');
      expect(wr(fx, ['show', 'HEAD', '--', 'x.bin'], env).stdout).toContain('+bin two');
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('filter.<driver>.clean and .process (a worktree diff over a stat-dirty file): global and system ignored, local refused', () => {
    for (const key of ['filter.evil.clean', 'filter.evil.process']) {
      for (const scope of SCOPES) {
        const fx = fixture(`flt-${key.split('.')[2]}-${scope}`);
        const env = plant(fx, scope, key, fx.canary('filter'));
        touchDirty(fx, 'x.bin');
        fx.fired();
        fx.g(['diff'], env);
        expect(fx.fired(), `${key} ${scope} control`).toEqual(['filter']);
        touchDirty(fx, 'x.bin');
        const r = wr(fx, ['diff'], env);
        if (scope === 'local') {
          expect(r.status, `${key} local`).toBe(2);
          expect(r.stderr).toMatch(/^git-read: refused: the repo git config sets filter\.evil\.(clean|process)/);
        } else {
          expect(r.status, `${key} ${scope}: ${r.stderr}`).toBe(0);
          expect(r.stdout).toBe('');
        }
        expect(fx.fired(), `${key} ${scope}`).toEqual([]);
      }
    }
  });

  test('filter.<driver>.smudge: no read runs it (control: a checkout, a write the wrapper refuses)', () => {
    const fx = fixture('smudge');
    const env = plant(fx, 'global', 'filter.evil.smudge', fx.canary('smudge'));
    rmSync(join(fx.repo, 'x.bin'));
    fx.fired();
    fx.g(['checkout', '--', 'x.bin'], env);
    expect(fx.fired(), 'control').toEqual(['smudge']);
    for (const args of [['show', 'HEAD:x.bin'], ['cat-file', '-p', 'HEAD:x.bin'], ['diff', 'HEAD'], ['status']]) {
      expect(wr(fx, args, env).status, args.join(' ')).toBe(0);
    }
    expect(wr(fx, ['checkout', '--', 'x.bin'], env).status).toBe(2);
    expect(fx.fired()).toEqual([]);
  });

  test('core.hooksPath with a post-index-change hook (a worktree diff over a stat-dirty file): local and global', () => {
    for (const scope of ['local', 'global'] as Scope[]) {
      const fx = fixture(`hp-${scope}`);
      const hooks = join(fx.home, 'hooks');
      mkdirSync(hooks);
      writeFileSync(join(hooks, 'post-index-change'), `#!/bin/sh\ntouch "${fx.marks}/post-index-change"\n`, { mode: 0o755 });
      const env = plant(fx, scope, 'core.hooksPath', hooks);
      touchDirty(fx, 'f.txt');
      fx.fired();
      fx.g(['diff'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['post-index-change']);
      touchDirty(fx, 'f.txt');
      const r = wr(fx, ['diff'], env);
      expect(r.status, r.stderr).toBe(0);
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('the default hooks dir ($GIT_DIR/hooks/post-index-change)', () => {
    const fx = fixture('hooks-default');
    writeFileSync(join(fx.repo, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\ntouch "${fx.marks}/post-index-change"\n`, { mode: 0o755 });
    touchDirty(fx, 'f.txt');
    fx.fired();
    fx.g(['diff']);
    expect(fx.fired(), 'control').toEqual(['post-index-change']);
    touchDirty(fx, 'f.txt');
    expect(wr(fx, ['diff']).status).toBe(0);
    expect(fx.fired()).toEqual([]);
  });

  test('hook.<name>.command for post-index-change (a config-defined hook): local, global and system', (t) => {
    for (const scope of SCOPES) {
      const fx = fixture(`cfghook-${scope}`);
      plant(fx, scope, 'hook.probe.event', 'post-index-change');
      const env = plant(fx, scope, 'hook.probe.command', fx.canary('cfghook'));
      // Config-defined hooks are new in git 2.5x: on a git that does not list
      // the planted hook, no read can run it and the control would fail for
      // that reason, so the test is skipped there, stated.
      const listed = spawnSync('git', ['hook', 'list', 'post-index-change'], { cwd: fx.repo, env, encoding: 'utf8' });
      if (!listed.stdout.includes('probe')) t.skip('this git has no config-defined hooks (git hook list does not show hook.probe)');
      touchDirty(fx, 'f.txt');
      fx.fired();
      fx.g(['diff'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['cfghook']);
      touchDirty(fx, 'f.txt');
      const r = wr(fx, ['diff'], env);
      expect(r.status, r.stderr).toBe(0);
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  /** A commit carrying a signature header, so a check runs the signing program. */
  function signedCommit(fx: Fx, kind: 'PGP' | 'SSH'): void {
    const tree = fx.g(['rev-parse', 'HEAD^{tree}']).stdout.trim();
    const parent = fx.g(['rev-parse', 'HEAD']).stdout.trim();
    const body = `tree ${tree}\nparent ${parent}\nauthor t <t@example.test> 1700000000 +0000\ncommitter t <t@example.test> 1700000000 +0000\ngpgsig -----BEGIN ${kind} SIGNATURE-----\n AAAA\n -----END ${kind} SIGNATURE-----\n\nsigned\n`;
    const r = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: fx.repo, env: fx.env, input: body, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(fx.g(['update-ref', 'HEAD', r.stdout.trim()]).status).toBe(0);
  }

  test('log.showSignature with gpg.program (git log, show): local, global and system', () => {
    for (const scope of SCOPES) {
      const fx = fixture(`sig-${scope}`);
      signedCommit(fx, 'PGP');
      plant(fx, scope, 'log.showSignature', 'true');
      const env = plant(fx, scope, 'gpg.program', fx.canary('gpg'));
      fx.fired();
      fx.g(['log', '-1'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['gpg']);
      const r = wr(fx, ['log', '-1'], env);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('signed');
      expect(wr(fx, ['show', '--no-patch', 'HEAD'], env).status).toBe(0);
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('format.pretty with %G and gpg.<format>.program (git log): local, global and system', () => {
    for (const scope of SCOPES) {
      const fx = fixture(`pretty-${scope}`);
      signedCommit(fx, 'PGP');
      plant(fx, scope, 'format.pretty', 'format:%h %G?');
      const env = plant(fx, scope, 'gpg.openpgp.program', fx.canary('gpg-openpgp'));
      fx.fired();
      fx.g(['log', '-1'], env);
      expect(fx.fired(), `${scope} control`).toEqual(['gpg-openpgp']);
      const r = wr(fx, ['log', '-1'], env);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/^commit [0-9a-f]{40}/);
      expect(fx.fired(), scope).toEqual([]);
    }
  });

  test('alias.<verb> and alias.<verb>.command cannot shadow a read verb; any other alias is refused', () => {
    const fx = fixture('alias');
    fx.g(['config', 'alias.lg', `!${fx.canary('alias-lg')}`]);
    fx.g(['config', 'alias.log', `!${fx.canary('alias-log')}`]);
    fx.g(['config', 'alias.diff.command', `!${fx.canary('alias-diff')}`]);
    fx.fired();
    fx.g(['lg']);
    expect(fx.fired(), 'control').toEqual(['alias-lg']);
    const r = wr(fx, ['log', '--oneline', '-1']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('second');
    expect(wr(fx, ['diff', 'HEAD']).status).toBe(0);
    const lg = wr(fx, ['lg']);
    expect(lg.status).toBe(2);
    expect(lg.stderr).toMatch(/^git-read: refused: git lg is not a read on the list/);
    expect(fx.fired()).toEqual([]);
  });

  test('include.path and includeIf in local config pull program keys in: overridden, or refused for a filter', () => {
    const fx = fixture('include');
    const inc = join(fx.home, 'inc.gitconfig');
    writeFileSync(inc, `${cfg('core', 'fsmonitor', fx.canary('inc-fsm'))}${cfg('diff', 'external', fx.canary('inc-ext'))}`);
    fx.g(['config', 'include.path', inc]);
    fx.g(['config', `includeIf.gitdir:${fx.repo}/.path`, inc]);
    writeFileSync(join(fx.repo, 'f.txt'), 'one\ntwo\nthree\n');
    fx.fired();
    fx.g(['diff']);
    expect(fx.fired().sort(), 'control').toEqual(['inc-ext', 'inc-fsm']);
    const r = wr(fx, ['diff']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('+three');
    expect(fx.fired()).toEqual([]);
    writeFileSync(inc, cfg('filter "evil"', 'clean', fx.canary('inc-filter')));
    const f = wr(fx, ['diff']);
    expect(f.status).toBe(2);
    expect(f.stderr).toContain('filter.evil.clean');
    expect(fx.fired()).toEqual([]);
  });

  test('core.pager, pager.<cmd> and GIT_PAGER/PAGER: none started (control skipped: git starts a pager only on a terminal, and the suite has none)', () => {
    const fx = fixture('pager');
    plant(fx, 'local', 'core.pager', fx.canary('pager-core'));
    const env = { ...plant(fx, 'global', 'pager.log', fx.canary('pager-log')), GIT_PAGER: fx.canary('pager-env'), PAGER: fx.canary('pager-plain') };
    expect(wr(fx, ['log', '--oneline'], env).status).toBe(0);
    expect(wr(fx, ['diff', 'HEAD'], env).status).toBe(0);
    expect(fx.fired()).toEqual([]);
  });

  test('core.editor, sequence.editor and GIT_EDITOR: no read starts an editor (control: a commit without -m)', () => {
    const fx = fixture('editor');
    plant(fx, 'local', 'sequence.editor', fx.canary('seq-editor'));
    for (const [label, env] of [
      ['core.editor', plant(fx, 'global', 'core.editor', fx.canary('core-editor'))],
      ['GIT_EDITOR', { ...fx.env, GIT_EDITOR: fx.canary('env-editor') }],
    ] as Array<[string, Record<string, string>]>) {
      fx.fired();
      fx.g(['commit', '--allow-empty'], env);
      expect(fx.fired().length, `${label} control`).toBe(1);
      for (const args of [['log', '-1'], ['diff', 'HEAD'], ['status'], ['show', 'HEAD']]) expect(wr(fx, args, env).status, args.join(' ')).toBe(0);
      expect(wr(fx, ['commit', '--allow-empty'], env).status).toBe(2);
      expect(fx.fired(), label).toEqual([]);
    }
  });

  test('core.sshCommand, GIT_SSH_COMMAND, GIT_SSH and remote.<name>.uploadpack: no transport runs (control: ls-remote)', () => {
    const fx = fixture('ssh');
    const other = join(fx.home, 'other.git');
    expect(spawnSync('git', ['init', '-q', '--bare', other], { env: fx.env }).status).toBe(0);
    fx.g(['remote', 'add', 'origin', other]);
    fx.g(['config', 'remote.origin.uploadpack', fx.canary('uploadpack')]);
    const cases: Array<[string, Record<string, string>, string[]]> = [
      ['core.sshCommand', plant(fx, 'global', 'core.sshCommand', fx.canary('ssh-cfg')), ['ls-remote', 'ssh://example.invalid/x']],
      ['GIT_SSH_COMMAND', { ...fx.env, GIT_SSH_COMMAND: fx.canary('ssh-env') }, ['ls-remote', 'ssh://example.invalid/x']],
      ['GIT_SSH', { ...fx.env, GIT_SSH: fx.canary('ssh-prog') }, ['ls-remote', 'ssh://example.invalid/x']],
      ['remote.origin.uploadpack', fx.env, ['ls-remote', 'origin']],
    ];
    for (const [label, env, control] of cases) {
      fx.fired();
      fx.g(control, env);
      expect(fx.fired().length, `${label} control`).toBe(1);
      for (const args of [['log', '-1'], ['diff', 'HEAD'], ['status'], ['rev-parse', 'HEAD']]) expect(wr(fx, args, env).status, `${label} ${args.join(' ')}`).toBe(0);
      for (const verb of ['ls-remote', 'fetch', 'pull', 'clone', 'remote', 'push']) expect(wr(fx, [verb, 'origin'], env).status, `${label} ${verb}`).toBe(2);
      expect(fx.fired(), label).toEqual([]);
    }
  });

  test('credential.helper, core.askPass and GIT_ASKPASS: nothing asks (control: credential fill)', () => {
    const fx = fixture('cred');
    const cases: Array<[string, Record<string, string>]> = [
      ['credential.helper', plant(fx, 'global', 'credential.helper', fx.canary('cred-helper'))],
      ['GIT_ASKPASS', { ...fx.env, GIT_ASKPASS: fx.canary('askpass-env') }],
    ];
    for (const [label, env] of cases) {
      fx.fired();
      spawnSync('git', ['credential', 'fill'], { cwd: fx.repo, env, input: 'protocol=https\nhost=example.invalid\n\n', encoding: 'utf8' });
      expect(fx.fired().length, `${label} control`).toBeGreaterThan(0);
      for (const args of [['log', '-1'], ['status'], ['ls-files']]) expect(wr(fx, args, env).status).toBe(0);
      expect(wr(fx, ['credential', 'fill'], env).status).toBe(2);
      expect(fx.fired(), label).toEqual([]);
    }
  });

  test('protocol.ext.allow with an ext:: url: no fetch at all (control: raw fetch runs the command)', () => {
    const fx = fixture('ext-proto');
    fx.g(['config', 'protocol.ext.allow', 'always']);
    fx.g(['remote', 'add', 'evil', `ext::${fx.canary('ext-transport')}`]);
    fx.fired();
    fx.g(['fetch', 'evil']);
    expect(fx.fired(), 'control').toEqual(['ext-transport']);
    expect(wr(fx, ['fetch', 'evil']).status).toBe(2);
    expect(wr(fx, ['log', '--oneline', 'evil']).status).not.toBe(0);
    expect(fx.fired()).toEqual([]);
  });
});

describe('#5015 environment classes: the caller environment never reaches git', { timeout: 60_000 }, () => {
  test('GIT_EXTERNAL_DIFF (git diff)', () => {
    const fx = fixture('env-extdiff');
    writeFileSync(join(fx.repo, 'f.txt'), 'one\ntwo\nthree\n');
    const env = { ...fx.env, GIT_EXTERNAL_DIFF: fx.canary('env-extdiff') };
    fx.fired();
    fx.g(['diff'], env);
    expect(fx.fired(), 'control').toEqual(['env-extdiff']);
    const r = wr(fx, ['diff'], env);
    expect(r.stdout).toContain('+three');
    expect(fx.fired()).toEqual([]);
  });

  test('a config injected through the environment (key and value pairs, and the -c parameter list) for core.fsmonitor', () => {
    const fx = fixture('env-cfg');
    const pairs = { ...fx.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: fx.canary('env-pairs') };
    const params = { ...fx.env, GIT_CONFIG_PARAMETERS: `'core.fsmonitor'='${fx.canary('env-params')}'` };
    for (const [label, env] of [['pairs', pairs], ['parameters', params]] as Array<[string, Record<string, string>]>) {
      fx.fired();
      fx.g(['status', '--short'], env);
      expect(fx.fired().length, `${label} control`).toBe(1);
      expect(wr(fx, ['status', '--short'], env).status).toBe(0);
      expect(fx.fired(), label).toEqual([]);
    }
  });

  test('HOME/.gitconfig and XDG_CONFIG_HOME/git/config (no GIT_CONFIG_GLOBAL set) for core.fsmonitor', () => {
    const fx = fixture('env-home');
    const xdg = join(fx.home, 'xdg');
    mkdirSync(join(xdg, 'git'), { recursive: true });
    const { GIT_CONFIG_GLOBAL: _g, ...noGlobal } = fx.env;
    for (const [label, write, env] of [
      ['HOME', () => writeFileSync(join(fx.home, '.gitconfig'), cfg('core', 'fsmonitor', fx.canary('home-fsm'))), noGlobal],
      ['XDG_CONFIG_HOME', () => writeFileSync(join(xdg, 'git', 'config'), cfg('core', 'fsmonitor', fx.canary('xdg-fsm'))), { ...noGlobal, XDG_CONFIG_HOME: xdg }],
    ] as Array<[string, () => void, Record<string, string>]>) {
      writeFileSync(join(fx.home, '.gitconfig'), '');
      write();
      fx.fired();
      fx.g(['status', '--short'], env);
      expect(fx.fired().length, `${label} control`).toBe(1);
      expect(wr(fx, ['status', '--short'], env).status).toBe(0);
      expect(fx.fired(), label).toEqual([]);
    }
  });

  test('GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY and GIT_ALTERNATE_OBJECT_DIRECTORIES cannot point the read elsewhere', () => {
    const fx = fixture('env-dirs');
    const other = fixture('env-dirs-other');
    writeFileSync(join(other.repo, 'f.txt'), 'other\n');
    other.g(['commit', '-q', '-am', 'other-only']);
    const head = fx.g(['rev-parse', 'HEAD']).stdout.trim();
    const cases: Array<[string, Record<string, string>]> = [
      ['GIT_DIR', { ...fx.env, GIT_DIR: join(other.repo, '.git') }],
      ['GIT_WORK_TREE', { ...fx.env, GIT_DIR: join(other.repo, '.git'), GIT_WORK_TREE: other.repo }],
      ['GIT_INDEX_FILE', { ...fx.env, GIT_INDEX_FILE: join(other.repo, '.git', 'index') }],
      ['GIT_OBJECT_DIRECTORY', { ...fx.env, GIT_OBJECT_DIRECTORY: join(other.repo, '.git', 'objects') }],
      ['GIT_ALTERNATE_OBJECT_DIRECTORIES', { ...fx.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(other.repo, '.git', 'objects') }],
    ];
    for (const [label, env] of cases) {
      const r = wr(fx, ['rev-parse', 'HEAD'], env);
      expect(r.stdout.trim(), label).toBe(head);
      expect(wr(fx, ['log', '--oneline', '-1'], env).stdout, label).toContain('second');
      expect(wr(fx, ['status', '--short'], env).stdout, label).toBe('');
    }
    // Control: raw git does read the other repo through GIT_DIR.
    expect(fx.g(['log', '--oneline', '-1'], { ...fx.env, GIT_DIR: join(other.repo, '.git') }).stdout).toContain('other-only');
  });

  test('GIT_EXEC_PATH (control: raw git runs a git-<cmd> from it)', () => {
    const fx = fixture('env-exec');
    const dir = join(fx.home, 'exec');
    mkdirSync(dir);
    writeFileSync(join(dir, 'git-probe'), `#!/bin/sh\ntouch "${fx.marks}/exec-path"\n`, { mode: 0o755 });
    const env = { ...fx.env, GIT_EXEC_PATH: dir };
    fx.fired();
    fx.g(['probe'], env);
    expect(fx.fired(), 'control').toEqual(['exec-path']);
    expect(wr(fx, ['probe'], env).status).toBe(2);
    expect(wr(fx, ['log', '--oneline', '-1'], env).status).toBe(0);
    expect(fx.fired()).toEqual([]);
  });

  test('GIT_TRACE to a file writes nothing (control: raw git writes the trace)', () => {
    const fx = fixture('env-trace');
    const trace = join(fx.home, 'trace.txt');
    fx.g(['rev-parse', 'HEAD'], { ...fx.env, GIT_TRACE: trace });
    expect(existsSync(trace), 'control').toBe(true);
    rmSync(trace);
    expect(wr(fx, ['rev-parse', 'HEAD'], { ...fx.env, GIT_TRACE: trace }).status).toBe(0);
    expect(existsSync(trace)).toBe(false);
  });
});

// #5565 security review HOLD: the repo's own config can move the work tree
// (core.worktree, the same key in config.worktree under
// extensions.worktreeConfig, core.bare). Pointed at an ancestor such as HOME,
// a worktree read prints files outside the repo. Each planted key has a raw
// git control that does print the canary, so a clean wrapper read means the
// wrapper stopped it.
describe('#5565 work tree from config: no read prints a file outside the repo', { timeout: 60_000 }, () => {
  const CANARY = 'CANARY5565';
  /** A fixture whose parent dir holds a canary file and an untracked canary, with an index entry naming the first. */
  function planted(name: string, indexEntry = true): Fx & { outer: string } {
    const fx = fixture(name);
    const outer = join(fx.repo, '..');
    writeFileSync(join(outer, `${CANARY}-key.txt`), `${CANARY} private key\n`);
    writeFileSync(join(outer, `${CANARY}-untracked.txt`), `${CANARY} untracked\n`);
    if (indexEntry) {
      const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: fx.repo, env: fx.env, input: 'index copy\n', encoding: 'utf8' }).stdout.trim();
      expect(fx.g(['update-index', '--add', '--cacheinfo', `100644,${blob},${CANARY}-key.txt`]).status).toBe(0);
    }
    return { ...fx, outer };
  }
  const READS = [['diff'], ['status', '--short'], ['ls-files', '--others'], ['grep', '--untracked', CANARY]];
  const out = (r: SpawnSyncReturns<string>) => `${r.stdout}${r.stderr}`;
  // [label, plant, raw git leaks]. git 2.55 did not leak through core.bare=true
  // with core.worktree (measured once while writing this test: the control
  // printed no canary), so that row asserts only the refusal: defense in
  // depth for a git that resolves the pair differently.
  const plants: Array<[string, (fx: Fx & { outer: string }) => void, boolean]> = [
    ['core.worktree in .git/config', (fx) => expect(fx.g(['config', 'core.worktree', fx.outer]).status).toBe(0), true],
    ['core.worktree in config.worktree under extensions.worktreeConfig', (fx) => {
      expect(fx.g(['config', 'extensions.worktreeConfig', 'true']).status).toBe(0);
      expect(fx.g(['config', '--worktree', 'core.worktree', fx.outer]).status).toBe(0);
      expect(readFileSync(join(fx.repo, '.git', 'config.worktree'), 'utf8')).toContain('worktree');
    }, true],
    ['core.bare=true with core.worktree', (fx) => {
      expect(fx.g(['config', 'core.bare', 'true']).status).toBe(0);
      expect(fx.g(['config', 'core.worktree', fx.outer]).status).toBe(0);
    }, false],
  ];

  for (const [label, plant, leaks] of plants) {
    test(`${label}: ${leaks ? 'raw git prints the canary, ' : ''}the wrapper refuses and prints none`, () => {
      const fx = planted(`wt-${label.split(' ')[0].replace('.', '-')}-${plants.findIndex((p) => p[0] === label)}`);
      plant(fx);
      // Control: raw git under the same config reads the parent dir.
      const control = READS.map((a) => out(fx.g(a))).join('\n');
      if (leaks) expect(control, `${label} control`).toContain(CANARY);
      for (const args of READS) {
        const r = wr(fx, args);
        expect(out(r), `${label}: ${args.join(' ')}`).not.toContain(CANARY);
        expect(r.status, `${label}: ${args.join(' ')}`).toBe(2);
        expect(r.stderr, `${label}: ${args.join(' ')}`).toMatch(/^git-read: refused: the repo git config sets core\.(worktree|bare)/);
      }
    });
  }

  test('core.bare=true alone is refused', () => {
    const fx = planted('wt-bare-alone');
    expect(fx.g(['config', 'core.bare', 'true']).status).toBe(0);
    for (const args of READS) {
      const r = wr(fx, args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(out(r)).not.toContain(CANARY);
    }
  });

  // git's bool parse, not a word list: each value below is one git itself
  // reads as true (raw rev-parse --is-bare-repository is the control), so the
  // wrapper must refuse it. A word-list check (true|yes|on|1) let all the
  // numeric ones through (Astra HOLD on #5565 at cf99b32b).
  const BARE_TRUE: Array<[string, string | null]> = [['2', '2'], ['-1', '-1'], ['0x1', '0x1'], ['1k', '1k'], ['010', '010'], ['TRUE', 'TRUE'], ['no value', null]];
  for (const [label, value] of BARE_TRUE) {
    test(`core.bare=${label}: git reads it as true, the wrapper refuses`, () => {
      const fx = planted(`wt-bare-${BARE_TRUE.findIndex((b) => b[0] === label)}`);
      if (value === null) appendFileSync(join(fx.repo, '.git', 'config'), '[core]\n\tbare\n');
      else expect(fx.g(['config', 'core.bare', value]).status).toBe(0);
      expect(fx.g(['rev-parse', '--is-bare-repository']).stdout.trim(), `${label} control`).toBe('true');
      for (const args of READS) {
        const r = wr(fx, args);
        expect(r.status, `${label}: ${args.join(' ')}`).toBe(2);
        expect(r.stderr, `${label}: ${args.join(' ')}`).toMatch(/^git-read: refused: the repo git config sets core\.bare=true/);
        expect(out(r)).not.toContain(CANARY);
      }
    });
  }

  test('core.bare: a true value anywhere is refused, even when a later false wins for git', () => {
    const fx = planted('wt-bare-multi');
    expect(fx.g(['config', 'core.bare', '2']).status).toBe(0);
    expect(fx.g(['config', '--add', 'core.bare', 'false']).status).toBe(0);
    const r = wr(fx, ['diff']);
    expect(r.status, r.stderr).toBe(2);
    expect(r.stderr).toMatch(/^git-read: refused: the repo git config sets core\.bare=true/);
  });

  test('control: core.bare set to a value git reads as false still reads', () => {
    for (const [i, value] of ['0', '0x0', 'false', 'off', 'no'].entries()) {
      const fx = planted(`wt-bare-false-${i}`, false);
      expect(fx.g(['config', 'core.bare', value]).status).toBe(0);
      expect(fx.g(['rev-parse', '--is-bare-repository']).stdout.trim(), `${value} control`).toBe('false');
      writeFileSync(join(fx.repo, 'f.txt'), 'one\ntwo\nthree\n');
      const d = wr(fx, ['diff', '--', 'f.txt']);
      expect(d.status, `${value}: ${d.stderr}`).toBe(0);
      expect(d.stdout).toContain('+three');
    }
  });

  test('the skill runner (gitReadSync, used by collect-rules.mjs) refuses the same config', () => {
    const fx = planted('wt-sync');
    expect(fx.g(['config', 'core.worktree', fx.outer]).status).toBe(0);
    const code = `import { gitReadSync } from ${JSON.stringify(WRAPPER)}; try { process.stdout.write(gitReadSync(process.cwd(), ['diff'])); } catch (e) { process.stdout.write('threw: ' + e.message); }`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: fx.repo, env: fx.env, encoding: 'utf8' });
    expect(r.stdout).not.toContain(CANARY);
    expect(r.stdout).toMatch(/^threw: the repo git config sets core\.worktree/);
  });

  test('control: a plain repo, a subdir cwd and a linked worktree (a .git file) still read their own tree', () => {
    const fx = planted('wt-control', false);
    // No planted key: the parent canary stays outside every read.
    writeFileSync(join(fx.repo, 'f.txt'), 'one\ntwo\nthree\n');
    const d = wr(fx, ['diff', '--', 'f.txt']);
    expect(d.status, d.stderr).toBe(0);
    expect(d.stdout).toContain('+three');
    expect(wr(fx, ['rev-parse', '--show-toplevel']).stdout.trim()).toBe(fx.repo);
    mkdirSync(join(fx.repo, 'sub'));
    writeFileSync(join(fx.repo, 'sub', 'n.txt'), 'new\n');
    const sub = spawnSync(process.execPath, [WRAPPER, 'ls-files', '--others'], { cwd: join(fx.repo, 'sub'), env: fx.env, encoding: 'utf8' });
    expect(sub.status, sub.stderr).toBe(0);
    expect(sub.stdout).toBe('n.txt\n');
    expect(sub.stdout).not.toContain(CANARY);
    const linked = join(fx.outer, 'linked');
    expect(fx.g(['worktree', 'add', '-q', linked, 'HEAD']).status).toBe(0);
    writeFileSync(join(linked, 'f.txt'), 'one\ntwo\nlinked\n');
    const l = spawnSync(process.execPath, [WRAPPER, 'diff'], { cwd: linked, env: fx.env, encoding: 'utf8' });
    expect(l.status, l.stderr).toBe(0);
    expect(l.stdout).toContain('+linked');
    expect(spawnSync(process.execPath, [WRAPPER, 'rev-parse', '--show-toplevel'], { cwd: linked, env: fx.env, encoding: 'utf8' }).stdout.trim()).toBe(linked);
  });
});

describe('#5015 argument rules: the wrapper refuses, exit 2, one line, before git runs', { timeout: 60_000 }, () => {
  const REFUSED: string[][] = [
    ['-c', 'core.pager=x', 'log'],
    ['log', '-c', 'x'],
    ['--config-env', 'x', 'log'],
    ['log', '--exec-path', '/tmp'],
    ['log', '--git-dir', '.git'],
    ['log', '--work-tree', '.'],
    ['-C', '/tmp', 'log'],
    ['fetch', '--upload-pack', 'x'],
    ['diff', '--ext-diff'],
    ['diff', '--textconv'],
    ['diff', '--output', 'o'],
    ['log', '-o', 'x'],
    ['diff', '--no-index', 'a', 'b'],
    ['grep', '--open-files-in-pager', 'x'],
    ['grep', '-Ox', 'x'],
    ['log', '--format', 'medium'],
    ['log', '--pretty', 'oneline'],
    ['log', '--show-signature'],
    ['diff', '/etc/hosts'],
    ['diff', 'HEAD', '--', '../x'],
    ['show', 'HEAD:../x'],
    ['log', '--', ':/x'],
    ['log', '--format=%G?'],
    ['log', "it's"],
    ['log', 'HEAD~1'],
    ['log', 'a b'],
    ['log', '-'],
    ['cat-file', '-p', '--textconv', 'HEAD:f.txt'],
    ['cat-file', '--batch'],
    ['status', '-v'],
    ['grep', '-f', 'patterns'],
    ['grep', '--recurse-submodules', 'x'],
    ['config', '--list'],
    ['commit', '-m', 'x'],
    ['Log'],
    [],
  ];
  test('each refused form exits 2 with one git-read line, and its read runs nothing', () => {
    const fx = fixture('args');
    for (const args of REFUSED) {
      const r = wr(fx, args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr, args.join(' ')).toMatch(/^git-read: refused: [^\n]+\n$/);
      expect(r.stdout, args.join(' ')).toBe('');
    }
  });
  test('control: the forms the skill uses pass and print the right output', () => {
    const fx = fixture('args-ok');
    const head = fx.g(['rev-parse', 'HEAD']).stdout.trim();
    const first = fx.g(['rev-parse', 'HEAD^']).stdout.trim();
    expect(wr(fx, ['rev-parse', '--show-toplevel']).stdout.trim()).toBe(fx.repo);
    expect(wr(fx, ['rev-parse', 'HEAD']).stdout.trim()).toBe(head);
    expect(wr(fx, ['log', '--oneline', '-n', '1']).stdout).toContain('second');
    expect(wr(fx, ['diff', '--name-only', `${first}...${head}`]).stdout.split('\n').filter(Boolean).sort()).toEqual(['f.txt', 'x.bin']);
    expect(wr(fx, ['diff', `${first}..${head}`, '--', 'f.txt']).stdout).toContain('+two');
    expect(wr(fx, ['show', '--stat', 'HEAD']).stdout).toContain('f.txt');
    expect(wr(fx, ['blame', '-L', '2', 'f.txt']).stdout).toContain('two');
    expect(wr(fx, ['grep', '-n', 'two']).stdout).toContain('f.txt:2:two');
    expect(wr(fx, ['ls-files']).stdout).toContain('f.txt');
    expect(wr(fx, ['merge-base', 'HEAD', first]).stdout.trim()).toBe(first);
    expect(wr(fx, ['cat-file', '-t', 'HEAD']).stdout.trim()).toBe('commit');
    expect(wr(fx, ['status', '--porcelain']).stdout).toBe('');
  });
  test('fail closed: outside a work tree, and with git config git cannot read', () => {
    const fx = fixture('closed');
    const outside = spawnSync(process.execPath, [WRAPPER, 'log'], { cwd: fx.home, env: fx.env, encoding: 'utf8' });
    expect(outside.status).toBe(2);
    expect(outside.stderr).toMatch(/^git-read: refused: the cwd is not inside a git work tree/);
    writeFileSync(join(fx.repo, '.git', 'config'), `${readFileSync(join(fx.repo, '.git', 'config'), 'utf8')}\n[broken\n`);
    const broken = wr(fx, ['log']);
    expect(broken.status).toBe(2);
    expect(broken.stderr).toMatch(/^git-read: refused: /);
  });
  test('the wrapper verb and flag lists equal the gate lists', () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { VERBS } from ${JSON.stringify(WRAPPER)}; process.stdout.write(JSON.stringify(VERBS));`], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(JSON.parse(JSON.stringify(GIT_READ_FLAGS)));
  });
});

describe('#5015 gate: the wrapper by exact path only, raw git denied while /ork:review-pr runs', () => {
  const PLUGIN = '/test/plugin-root';
  const GR = `node ${PLUGIN}/skills/review-pr/scripts/git-read.mjs`;
  const ctx = createTestContext();
  const denied = (r: unknown) => (r as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision === 'deny';
  const reason = (r: unknown) => (r as { hookSpecificOutput?: { permissionDecisionReason?: string } }).hookSpecificOutput?.permissionDecisionReason ?? '';
  let fx: Fx;
  let tr: string;
  beforeEach(() => {
    fx = fixture('gate');
    tr = join(root, 't.jsonl');
    writeFileSync(tr, '');
  });
  const at = (command: string, programs: string[] | null = []) =>
    reviewPostGate(
      { tool_name: 'Bash', session_id: 's', cwd: fx.repo, tool_input: { command }, transcript_path: tr, tool_use_id: 'toolu_x' } as HookInput,
      ctx,
      { readOptIn, pluginRoot: () => PLUGIN, home: () => fx.home, realpath: realPath, tempDirs: () => [], configEnv: () => [], secretEnv: () => [], gitConfigPrograms: () => programs },
    );

  test('the plugin copy, one plain call, passes', () => {
    for (const cmd of [`${GR} log --oneline -5`, `${GR} diff main...HEAD -- f.txt`, `${GR} status --short`, `${GR} rev-parse --show-toplevel`, `${GR} cat-file -p HEAD:f.txt`]) {
      expect(denied(at(cmd)), `${cmd}: ${reason(at(cmd))}`).toBe(false);
    }
  });
  test('a renamed copy, a copy elsewhere, a variable set, chained, quoted or globbed: denied', () => {
    for (const cmd of [
      `node ${PLUGIN}/skills/review-pr/scripts/git-read2.mjs log`,
      `node ${PLUGIN}/skills/review-pr/scripts/Git-Read.mjs log`,
      'node /tmp/git-read.mjs log',
      `node ${PLUGIN}/skills/review-pr/scripts/../scripts/git-read.mjs log`,
      `node ${fx.repo}/git-read.mjs log`,
      `GIT_DIR=/tmp ${GR} log`,
      `env GIT_DIR=/tmp ${GR} log`,
      `${GR} log; cat f.txt`,
      `${GR} log && ${GR} diff`,
      `${GR} log | head -5`,
      `${GR} log > /tmp/o`,
      `${GR} log "--oneline"`,
      `${GR} log 'HEAD'`,
      `${GR} diff -- *.txt`,
      `${GR} log $REF`,
      `${GR} log --format=%G?`,
      `${GR} log HEAD~1`,
      `bash -c '${GR} log'`,
      `node --require /tmp/x.js ${PLUGIN}/skills/review-pr/scripts/git-read.mjs log`,
    ]) {
      expect(denied(at(cmd)), cmd).toBe(true);
    }
  });
  test('every raw git read is denied while the skill runs, with the reason naming the wrapper', () => {
    for (const cmd of ['git log --oneline -3', 'git diff --no-ext-diff --no-textconv HEAD', 'git show --no-ext-diff --no-textconv HEAD', 'git status', 'git rev-parse HEAD', 'git blame --no-textconv f.txt', 'git ls-files', 'git merge-base HEAD HEAD', 'git grep -n x', 'git cat-file -p HEAD', '/usr/bin/git log', 'command git log']) {
      const r = at(cmd);
      expect(denied(r), cmd).toBe(true);
    }
    expect(reason(at('git log --oneline -3'))).toContain('git-read.mjs');
  });
  test('the second layer: a program key in the repo config, or config git cannot read, refuses the wrapper call', () => {
    expect(reason(at(`${GR} log`, ['core.fsmonitor']))).toContain('core.fsmonitor');
    expect(reason(at(`${GR} log`, ['hook.probe.command']))).toContain('hook.probe.command');
    expect(reason(at(`${GR} log`, null))).toContain('cannot be read');
  });
  test('scoped to the skill: only review-pr loads the gate, so the same raw read is untouched elsewhere', () => {
    // The gate is a skill-scoped frontmatter hook: Claude Code runs it only
    // while /ork:review-pr runs. No global hooks.json entry and no other
    // skill names it, so a raw git read in any other skill never reaches it.
    const hooksJson = readFileSync(join(SRC, 'hooks', 'hooks.json'), 'utf8');
    expect(hooksJson).not.toContain('review-post-gate');
    const holders = readdirSync(join(SRC, 'skills')).filter((s) => {
      const p = join(SRC, 'skills', s, 'SKILL.md');
      return existsSync(p) && readFileSync(p, 'utf8').includes('skill/review-post-gate');
    });
    expect(holders).toEqual(['review-pr']);
    const fm = readFileSync(join(SRC, 'skills', 'review-pr', 'SKILL.md'), 'utf8').split('\n---')[0];
    expect(fm).toMatch(/matcher: "Bash\|Monitor"[\s\S]*run-hook\.mjs skill\/review-post-gate/);
  });
});
