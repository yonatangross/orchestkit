/**
 * bun writes through a symlinked node_modules into the tree the link points at. The guard denies
 * only what it can read with certainty, so these tests check both sides: every plain form is denied
 * where node_modules is a link, and nothing is denied that does not write through one. The last
 * suite runs generated commands in a real bash with a stub bun to hold the second half.
 * The stub and the fixtures copy what Bun 1.4.5 was measured to do.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookInput } from '../../../types.js';
import { bunInstallSymlinkGuard } from '../../../pretool/bash/bun-install-symlink-guard.js';
import { guards } from '../../../pretool/guards.js';

const PROBE = new URL('../../../lib/fs-probe.ts', import.meta.url).href;
const DEPS = { dependencies: { lib: '1.0.0', other: '1.0.0' } };
let base: string;
let root: string;

const manifest = (dir: string, body: unknown): void => {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, 'package.json'), typeof body === 'string' ? body : JSON.stringify(body));
};
const file = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const link = (dir: string): void => {
  mkdirSync(join(root, dir), { recursive: true });
  symlinkSync(join(root, 'shared'), join(root, dir, 'node_modules'));
};

/**
 * `wt` and its `hooks`, `my dir`, `pkgs/a` (a workspace member) and `pkgs/u` (listed, but no member
 * because it has no name) are the linked side; `real` and `free` are not.
 */
function fixture(): void {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'shared'), { recursive: true });
  manifest('wt', { workspaces: ['pkgs/*'], ...DEPS });
  for (const dir of ['wt/hooks', 'wt/my dir', 'wt/real', 'free', 'free/linked', 'home/proj', 'cdpath/hooks', 'wt/pkgs/u']) manifest(dir, DEPS);
  manifest('wt/pkgs/a', { name: 'a', ...DEPS });
  for (const dir of ['wt', 'wt/hooks', 'wt/my dir', 'free/linked', 'home/proj', 'wt/nopkg', 'wt/pkgs/a', 'wt/pkgs/u']) link(dir);
  mkdirSync(join(root, 'wt/real/node_modules'));
  symlinkSync(join(root, 'wt/hooks'), join(root, 'wt/alias'));
  symlinkSync(join(root, 'wt/hooks'), join(root, 'free/alias'));
}

const input = (command: string, dir: string): HookInput =>
  ({ hook_event: 'PreToolUse', tool_name: 'Bash', session_id: 's', cwd: join(root, dir), tool_input: { command: command.replaceAll('@', root) } }) as HookInput;

/** The linked node_modules a command is denied for, relative to the fixture, or the other decision. */
function verdict(command: string, dir = 'wt'): string {
  const out = bunInstallSymlinkGuard(input(command, dir)).hookSpecificOutput;
  if (out?.permissionDecision !== 'deny') return out?.permissionDecision ?? 'allow';
  return /shared tree: (.*)\/node_modules is a symlink/.exec(out.permissionDecisionReason ?? '')?.[1].slice(root.length + 1) ?? 'deny without a path';
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'bun-guard-')));
  root = join(base, 'f');
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
beforeEach(() => {
  fixture();
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CDPATH', '');
});
afterEach(() => vi.unstubAllEnvs());

const BUN = ['bun install', 'bun i', 'bun ci', 'bun add zod', 'bun a @types/node@22', 'bun install zod', 'bun remove lib', 'bun rm lib', 'bun update', 'bun update lib'];

describe.each(BUN)('%s', (bun) => {
  it.each([
    ['X', 'wt'],
    ['X --silent --no-save', 'wt'],
    ['NODE_ENV=production CI=1 X', 'wt'],
    ['X 2>&1', 'wt'],
    ['X > out.log 2>&1', 'wt'],
    ['X >/dev/null 2>&1', 'wt'],
    ['X 2>&1 | tail -5', 'wt'],
    ['X | head -n 3', 'wt'],
    ['X 2>&1 | tee out.log', 'wt'],
    ['X # a note', 'wt'],
    ['cd hooks && X', 'wt/hooks'],
    ['cd hooks; X', 'wt/hooks'],
    ['cd hooks\nX', 'wt/hooks'],
    ['cd "my dir" && X', 'wt/my dir'],
    ["cd 'my dir' && X | tail -3", 'wt/my dir'],
    ['cd @/free && cd linked && X', 'free/linked'],
    ['cd ~/proj && X', 'home/proj'],
    ['cd ../free/linked && X', 'free/linked'],
    ['cd hooks || exit 1\nX', 'wt/hooks'],
    ['cd hooks || exit 1; X', 'wt/hooks'],
    ['(cd hooks && X)', 'wt/hooks'],
    ['(cd hooks && X) 2>&1 | tail -5', 'wt/hooks'],
    ['(cd real && X) && X', 'wt'],
    ['X --cwd hooks', 'wt/hooks'],
    ['X --cwd=hooks', 'wt/hooks'],
    ['X --cwd "my dir"', 'wt/my dir'],
    ['X --cwd ~/proj', 'home/proj'],
    ['git pull && X && bun test', 'wt'],
    ['git pull 2>&1 | tail -3 && X', 'wt'],
    ['echo start; X; echo done', 'wt'],
    ['git pull\n\ncd hooks &&\n  X\necho done', 'wt/hooks'],
    ['cd missing; X', 'wt'],
    ['X && echo "done $(date)"', 'wt'],
    ['git rev-parse HEAD; X', 'wt'],
    ['export PATH="@/bin:$PATH"; X', 'wt'],
  ])('denies %s', (shape, where) => {
    const command = shape.replaceAll('X', bun);
    expect(verdict(command)).toBe(where);
    // The same command is allowed once that link is a real directory.
    rmSync(join(root, where, 'node_modules'));
    mkdirSync(join(root, where, 'node_modules'));
    expect(verdict(command)).not.toBe(where);
  });

  it('denies --cwd=DIR before the subcommand', () => expect(verdict(bun.replace('bun', 'bun --cwd=hooks'))).toBe('wt/hooks'));

  it.each([
    'X --dry-run', 'X --lockfile-only', 'X --help', 'X -h', 'X -g', 'X --global', 'X --no-such-flag', 'X --cwd "$DIR"', 'X --cwd', 'X $FLAGS',
    'cd real && X', 'cd real; X', '(cd real && X)', 'X --cwd real', 'cd @/free && X', 'cd missing && X', 'cd missing || exit 1; X', 'git clone u missing; cd missing; X',
    'cd "$DIR" && X', 'cd $(pwd) && X', 'cd rea* && X', 'cd my\\ dir && X', 'cd ~/"proj" && X', 'cd - && X', 'cd && X', 'pushd hooks && X',
    'HOME=/x; cd ~/proj && X', 'CDPATH=@/cdpath; cd hooks && X', 'BUN_OPTIONS=--dry-run X',
    'unlink node_modules && X', 'unlink node_modules; X', 'rm node_modules && X', 'npm install && X', 'make clean && X', "echo '{}' > package.json; X",
    'test -L node_modules || X', '[ ! -L node_modules ] && X', '[ ! -L node_modules ] || exit 1; X', '[ -L node_modules ] && exit 1; X', 'false && X', 'git pull || X', 'exit 0; X', '! git pull && X',
    'if false; then X; fi', 'for d in real; do X; done', 'while false; do X; done', 'case a in b) X;; esac', 'f() { X; }', '{ cd real; X; }', 'cd real & X', 'X & unlink node_modules', 'X | unlink node_modules',
    'eval "X"', "bash -c 'X'", 'alias bun=true; X', 'bun() { :; }; X', 'env -C real X', 'cat <<EOF\nX\nEOF', 'X <<EOF\nEOF', "echo 'X'", 'echo "\nX\n"', '# X',
    'X > missing/out.log', 'X < missing', 'X; fi', 'X && && echo', '(X', "X; echo 'open", 'X |& tail',
    'git rev-parse -q --verify nosuch && X', 'git show HEAD:nosuch && X', 'git show HEAD:nosuch || exit 0; X',
    'PATH=/usr/bin:$PATHS; X', 'PATH=$PATH_S X', "export PATH='$PATH'; X", "PATH='$PATH' X", 'path=/x; X',
    'HOME=/x X', 'NPM_CONFIG_USERCONFIG=/x X', 'echo dry-run=true > .npmrc; X',
  ])('allows %s', (shape) => expect(verdict(shape.replaceAll('X', bun))).toBe('allow'));
});

describe('a PATH value with many $PATH and a stray quote', () => {
  const many = '$PATH:'.repeat(15_000);
  /** The old check took about 0.9 s on this line (the cost grew with the square of the repeats); a linear one takes a few ms. */
  const timed = (command: string): [string, number] => {
    const start = performance.now();
    const result = verdict(command);
    return [result, performance.now() - start];
  };

  it('is read in linear time', () => {
    const [result, ms] = timed(`PATH="${many}'" bun install`);
    expect(result).toBe('allow');
    expect(ms).toBeLessThan(250);
  });

  it('keeps the verdicts: denied while $PATH stays, allowed once a quote or backslash is in', () => {
    const [result, ms] = timed(`PATH="${many}/x" bun install`);
    expect(result).toBe('wt');
    expect(ms).toBeLessThan(250);
    expect(verdict(`PATH="${many}\\x" bun install`)).toBe('allow');
    expect(verdict('PATH="/x:$PATHS" bun install')).toBe('allow');
  });
});

describe('the directory bun writes in', () => {
  it.each([
    ['a subdirectory without a package.json installs in the nearest one above', 'cd nopkg && bun install', 'wt'],
    ['a workspace member installs in the workspace root', 'cd pkgs/a && bun install', 'wt'],
    ['a directory the workspace list does not name installs in itself', 'cd hooks && bun install', 'wt/hooks'],
    ['a linked path is followed', 'cd alias && bun install', 'wt/hooks'],
    ['a path the shell and bun read differently is not certain', 'bun install --cwd ../free/alias/..', 'allow'],
    ['removing a package that is not a dependency', 'bun remove zod', 'allow'],
    ['bun --cwd DIR install runs a script named install, and fails', 'bun --cwd hooks install', 'allow'],
    ['bun add without a name', 'bun add', 'allow'],
    ['a subcommand that does not install', 'bun run build', 'allow'],
    ['a frozen install that names a package fails', 'bun add zod --frozen-lockfile', 'allow'],
  ])('%s', (_, command, where) => expect(verdict(command)).toBe(where));

  it.each([
    ['an object list', { workspaces: { packages: ['./pkgs/*/'] }, ...DEPS }, 'wt'],
    ['a deep list', { workspaces: ['pkgs/**'], ...DEPS }, 'wt'],
    ['an exact list', { workspaces: ['pkgs/a'], ...DEPS }, 'wt'],
    ['a list that names something else', { workspaces: ['apps/*'], ...DEPS }, 'wt/pkgs/a'],
    ['an empty list', { workspaces: [], ...DEPS }, 'wt/pkgs/a'],
    ['an exclusion', { workspaces: ['pkgs/*', '!pkgs/a'], ...DEPS }, 'allow'],
    ['a pattern it does not read', { workspaces: ['p*/a'], ...DEPS }, 'allow'],
    ['a path it does not read', { workspaces: ['pkgs//a'], ...DEPS }, 'allow'],
    ['a package.json it cannot parse', '{ // note\n}', 'allow'],
  ])('reads a workspace root with %s', (_, body, where) => {
    manifest('wt', body);
    expect(verdict('bun install', 'wt/pkgs/a')).toBe(where);
  });

  describe.each(['bun install', 'bun add zod'])('in a listed directory that bun does not take as a member: %s', (command) => {
    it.each([
      ['no name', ['pkgs/*'], 'pkgs/a', DEPS],
      ['no name, exact path', ['pkgs/a'], 'pkgs/a', DEPS],
      ['an empty name', ['pkgs/*'], 'pkgs/a', { name: '', ...DEPS }],
      ['a name that is not a string', ['pkgs/*'], 'pkgs/a', { name: 5, ...DEPS }],
      ['a dot directory', ['*'], '.tool', { name: 'a', ...DEPS }],
      ['a dot directory on the way', ['pkgs/**'], 'pkgs/x/.h/a', { name: 'a', ...DEPS }],
      ['a nested node_modules', ['pkgs/**'], 'pkgs/x/node_modules/q', { name: 'a', ...DEPS }],
    ])('allows %s', (_, workspaces, dir, body) => {
      manifest('wt', { workspaces, ...DEPS });
      manifest(`wt/${dir}`, body);
      expect(verdict(command, `wt/${dir}`)).toBe('allow');
      expect(verdict(`cd ${dir} && ${command}`)).toBe('allow');
    });
  });

  it.each([
    ['a dot directory named by its path', ['.tool'], '.tool'],
    ['a wildcard under a dot directory', ['.tools/*'], '.tools/a'],
    ['the directory of a deep list itself', ['pkgs/**'], 'pkgs'],
    ['a deep list, two levels down', ['pkgs/**'], 'pkgs/x/y'],
    ['one list entry that skips it and one that names it', ['*', '.tool'], '.tool'],
  ])('takes as a member: %s', (_, workspaces, dir) => {
    manifest('wt', { workspaces, ...DEPS });
    manifest(`wt/${dir}`, { name: 'm' });
    expect(verdict('bun install', `wt/${dir}`)).toBe('wt');
  });

  describe('a workspace root with no dependencies of its own', () => {
    const at = (workspaces: unknown, member: unknown, dir = 'pkgs/a'): void => {
      rmSync(join(root, 'wt/pkgs'), { recursive: true });
      manifest('wt', { name: 'r', workspaces });
      if (member !== undefined) manifest(`wt/${dir}`, member);
    };
    it.each([
      ['a wildcard', ['pkgs/*'], 'pkgs/a'],
      ['an exact path', ['pkgs/a'], 'pkgs/a'],
      ['a bare wildcard', ['*'], 'a'],
      ['a deep wildcard', ['pkgs/**'], 'pkgs/a'],
      ['an object list', { packages: ['pkgs/*'] }, 'pkgs/a'],
      ['a dot directory named by its path', ['.tool'], '.tool'],
    ])('is written for one named member without dependencies: %s', (_, workspaces, dir) => {
      at(workspaces, { name: 'a' }, dir);
      for (const command of ['bun install', 'bun install --production', 'bun update']) expect(verdict(command)).toBe('wt');
    });
    it.each([
      ['no member', ['pkgs/*'], undefined, 'pkgs/a'],
      ['a missing exact path', ['pkgs/a'], undefined, 'pkgs/a'],
      ['only an unnamed one', ['pkgs/*'], DEPS, 'pkgs/a'],
      ['only an empty name', ['pkgs/a'], { name: '' }, 'pkgs/a'],
      ['only a dot directory', ['*'], { name: 'a' }, '.tool'],
      ['only a node_modules directory', ['pkgs/*'], { name: 'a' }, 'pkgs/node_modules'],
      ['an excluded one', ['pkgs/*', '!pkgs/a'], { name: 'a' }, 'pkgs/a'],
      ['only itself', ['.'], undefined, 'pkgs/a'],
    ])('is allowed with %s', (_, workspaces, member, dir) => {
      at(workspaces, member, dir);
      expect(verdict('bun install')).toBe('allow');
    });
  });

  it('does not count an optional peer', () => {
    const peer = { peerDependencies: { lib: '1' } };
    manifest('wt/hooks', peer);
    expect(verdict('cd hooks && bun install')).toBe('wt/hooks');
    manifest('wt/hooks', { ...peer, peerDependenciesMeta: { lib: { optional: true } } });
    expect(verdict('cd hooks && bun install')).toBe('allow');
    manifest('wt/hooks', { ...peer, devDependencies: { lib: '1' }, peerDependenciesMeta: { lib: { optional: true } } });
    expect(verdict('cd hooks && bun install')).toBe('wt/hooks');
  });

  it.each([
    ['wt/.npmrc', 'dry-run=true\n'],
    ['wt/.npmrc', 'omit=dev\n'],
    ['home/.npmrc', 'dry-run=true\n'],
    ['home/.bunfig.toml', '[install]\ndryRun = true\n'],
    ['xdg/.bunfig.toml', '[install]\ndryRun = true\n'],
    ['userconfig', 'dry-run=true\n'],
    ['wt/bunfig.toml', '[install]\nproduction = true\n'],
    ['wt/bunfig.toml', '[install]\ndev = false\n'],
    ['wt/bunfig.toml', 'install.dev = false\n'],
    ['wt/bunfig.toml', '[install]\noptional = false\n'],
    ['wt/bunfig.toml', '[install]\npeer = false\n'],
  ])('allows when %s holds %j', (path, text) => {
    manifest('wt', { devDependencies: { lib: '1' } });
    vi.stubEnv('XDG_CONFIG_HOME', join(root, 'xdg'));
    vi.stubEnv('NPM_CONFIG_USERCONFIG', join(root, 'userconfig'));
    expect(verdict('bun install')).toBe('wt');
    file(path, text);
    expect(verdict('bun install')).toBe('allow');
  });

  it('allows when the command moves the config directory', () => {
    expect(verdict('export XDG_CONFIG_HOME=/x; bun install')).toBe('allow');
  });

  it('still denies with config that does not bear on it', () => {
    file('wt/.npmrc', 'legacy-peer-deps=true\n@x:registry=https://npm.pkg.dev/\n');
    file('wt/bunfig.toml', '[install]\nexact = true\nlinker = "hoisted"\n');
    expect(verdict('bun install')).toBe('wt');
  });

  // Measured on Bun 1.4.5: `bun install` writes the project's node_modules with globalDir set in either file.
  it.each([
    ['wt/bunfig.toml', '[install]\nglobalDir = "/x/global"\n'],
    ['wt/bunfig.toml', 'install.globalDir = "/x/global"\n'],
    ['home/.bunfig.toml', '[install]\nglobalDir = "/x/global"\n'],
  ])('still denies when %s holds %j', (path, text) => {
    file(path, text);
    expect(verdict('bun install')).toBe('wt');
    expect(verdict('bun add zod')).toBe('wt');
  });

  it.each(['package.json', 'bunfig.toml', '.npmrc'])('allows without waiting when %s is very large, a directory or a named pipe', (name) => {
    const path = join(root, 'wt/hooks', name);
    const text = name === 'package.json' ? JSON.stringify(DEPS) : '';
    writeFileSync(path, text.padEnd(1024 * 1024));
    expect(verdict('cd hooks && bun install')).toBe('wt/hooks');
    writeFileSync(path, text.padEnd(1024 * 1024 + 1));
    expect(verdict('cd hooks && bun install')).toBe('allow');
    rmSync(path);
    mkdirSync(path);
    expect(verdict('cd hooks && bun install')).toBe('allow');
    rmSync(path, { recursive: true });
    execFileSync('mkfifo', [path]);
    // First in a child with a time limit: a blocking read would hang this process, not fail the test.
    const probe = `import { readTextPath } from ${JSON.stringify(PROBE)}; try { readTextPath(${JSON.stringify(path)}); } catch { process.stdout.write('refused'); }`;
    const args = ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', probe];
    expect(execFileSync(process.execPath, args, { timeout: 20_000, encoding: 'utf8' })).toBe('refused');
    expect(verdict('cd hooks && bun install')).toBe('allow');
  }, 30_000);

  it('allows an install with nothing to install', () => {
    manifest('wt/hooks', { name: 'empty', devDependencies: {} });
    expect(verdict('cd hooks && bun install')).toBe('allow');
    manifest('wt/hooks', { devDependencies: { lib: '1' } });
    expect(verdict('cd hooks && bun install')).toBe('wt/hooks');
    expect(verdict('cd hooks && bun install --production')).toBe('allow');
  });

  it('allows a dangling link and a bunfig.toml dry run', () => {
    writeFileSync(join(root, 'wt/bunfig.toml'), '[install]\ndryRun = true\n');
    expect(verdict('bun install')).toBe('allow');
    rmSync(join(root, 'shared'), { recursive: true });
    expect(verdict('cd hooks && bun install')).toBe('allow');
  });

  it('does not trust a bare cd when CDPATH is in the environment', () => {
    vi.stubEnv('CDPATH', join(root, 'cdpath'));
    expect(verdict('cd hooks && bun install')).toBe('allow');
    expect(verdict('cd ./hooks && bun install')).toBe('wt/hooks');
  });
});

it('gives up on a line with very many directory changes instead of running long', () => {
  expect(verdict(`${'cd .; '.repeat(20)}bun install`)).toBe('wt');
  expect(verdict(`${'cd .; '.repeat(5000)}bun install`)).toBe('allow');
});

describe('through pretool/guards', () => {
  it('is wired: denies, names the link and gives the fix', () => {
    const out = guards(input('cd hooks && bun install', 'wt')).hookSpecificOutput;
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toContain(`Run unlink on ${join(root, 'wt/hooks/node_modules')} first`);
    // "may": an up to date tree reports no changes.
    expect(out?.permissionDecisionReason).toContain('bun may write into the shared tree');
    expect(guards(input('cd real && bun install', 'wt')).hookSpecificOutput?.permissionDecision).toBeUndefined();
  });
});

describe('generated commands in a real bash', () => {
  /** Records each node_modules link a bun install reaches, the way real bun picks the directory. */
  const STUB = `#!/bin/bash
sub=; d=$(pwd -P)
while [ $# -gt 0 ]; do
  case $1 in
    --cwd=*) d=$(cd "$d" && cd -P "\${1#--cwd=}" 2>/dev/null && pwd -P) || exit 1 ;;
    --cwd) [ -n "$sub" ] || exit 1; shift; d=$(cd "$d" && cd -P "$1" 2>/dev/null && pwd -P) || exit 1 ;;
    --dry-run) exit 0 ;;
    --silent) ;;
    install|i|update) sub=$1 ;;
    *) exit 1 ;;
  esac
  shift
done
[ -n "$sub" ] && [ -z "$BUN_OPTIONS" ] || exit 0
while [ ! -f "$d/package.json" ]; do d=$(dirname "$d"); [ "$d" = / ] && exit 1; done
case $d in */wt/pkgs/*) grep -q '"name":"[^"]' "$d/package.json" && d=\${d%/pkgs/*} ;; esac
[ -L "$d/node_modules" ] && echo "$d/node_modules" >> "$BUN_LOG"
exit 0
`;
  const DIRS = ['hooks', './hooks', '"my dir"', 'real', 'nopkg', 'pkgs/a', 'pkgs/u', '..', '../free', '../free/linked', 'alias', 'alias/..', '../free/alias/..', 'missing', '~/proj', '$D', '"$D"', 'hook*', 'my\\ dir', '~/"proj"', '-'];
  const BUNS = ['bun install', 'bun i', 'bun update', 'bun install --silent', 'bun install --dry-run', 'bun install --bad', 'bun install --cwd DIR', 'bun i --cwd=DIR', 'bun --cwd=DIR install', 'bun --cwd DIR install', 'A=1 bun i', 'BUN_OPTIONS=--dry-run bun i', 'bun i $NONE', 'bun i "--dry-run"', 'bun i \\\n --dry-run', 'bun i --dry\\-run', 'env -C real bun i', 'HOME=/x bun i'];
  const ENDS = ['', '', '', ' 2>&1', ' 2>&1 | tail -2', ' | cat', ' > out.log', ' > missing/x', ' < missing', ' # x', ' |& cat', ' <<< x'];
  const OTHERS = ['cd DIR', 'cd DIR', 'cd DIR', 'cd DIR || exit 1', 'cd DIR | cat', 'echo a', 'pwd', 'ls missing', 'true', 'false', 'exit 0', 'set -e', 'set -n', 'unlink node_modules', 'rm hooks/node_modules', 'mkdir -p missing', "echo '{}' > nopkg/package.json", 'test -L node_modules',
    '[ ! -L node_modules ] || exit 1', '[ -L node_modules ] && exit 1', 'CDPATH=$C', 'CDPATH=$C cd DIR', 'HOME=$C', 'cd() { :; }', 'bun() { :; }', 'pushd DIR', 'if false; then', 'if true; then', 'fi', '{', '}', '(', ')', 'for i in 1; do', 'done', 'eval "cd real"', "bash -c 'cd hooks'", 'cat <<E\ncd real\nE', "echo '", 'return', 'exec true', '! true', 'mv node_modules nm', 'unlink node_modules', 'PATH=/x', 'printf -v PATH x'];
  const JOINS = [' && ', ' && ', ' && ', '; ', '; ', '\n', '\n', ' &&\n', ' || ', ' | ', ' & ', ' ;; ', ' && && ', '\r\n'];

  it('never denies a command that does not write through the link it names', { timeout: 120_000 }, () => {
    // A fixed seed: the same commands on every run.
    let seed = 5771;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (from: string[]): string => from[Math.floor(random() * from.length)];
    const step = (): string => (random() < 0.5 ? pick(BUNS) + pick(ENDS) : pick(OTHERS)).replaceAll('DIR', () => pick(DIRS));
    const list = (): string => {
      let text = '';
      for (let n = 1 + Math.floor(random() * 4); n > 0; n--) text += (random() < 0.1 ? `(${step()} && ${step()})` : step()) + (n > 1 ? pick(JOINS) : '');
      return text;
    };
    const bin = join(base, 'bin');
    const log = join(base, 'log');
    mkdirSync(bin);
    writeFileSync(join(bin, 'bun'), STUB);
    chmodSync(join(bin, 'bun'), 0o755);

    const count = Number(process.env.BUN_GUARD_FUZZ ?? 500);
    const falseStops: string[] = [];
    let denied = 0;
    for (let i = 0; i < count; i++) {
      fixture();
      rmSync(log, { force: true });
      const command = list();
      const where = verdict(command);
      if (where === 'allow') continue;
      denied++;
      try {
        const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, 'home'), BUN_LOG: log, C: join(root, 'cdpath'), D: 'real' };
        execFileSync('bash', ['-c', command], { cwd: join(root, 'wt'), env, stdio: 'ignore', timeout: 10_000 });
      } catch {
        // A nonzero exit is fine: only what bun reached counts.
      }
      const reached = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : [];
      if (!reached.includes(join(root, where, 'node_modules'))) falseStops.push(command);
    }
    expect(falseStops).toEqual([]);
    expect(denied).toBeGreaterThan(count / 20);
  });
});
