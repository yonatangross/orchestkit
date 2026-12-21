// Scan the generated Claude mirror, including examples and script comments.
// Literal shell commands, MCP command/args and JS string arrays only. Does not
// evaluate shell expansion, aliases, computed arguments, escaped strings or
// args before command, npm --yes exec or unquoted-key objects.
// Does not resolve transitives or check project lockfiles.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDistExcluded } from '../../scripts/ci/dist-sync.mjs';

const npmPin = /^(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const pythonPin = /^[\w.-]+(?:\[[\w.,-]+\])?==\d+(?:\.\d+)+$/;

// Value-taking options from uv run --help. A separate value is not the executable.
// The dependency-injecting options are rejected before this lookup.
const uvValueOptions = new Set([
  '--extra', '--no-extra', '--group', '--no-group', '--only-group', '--no-editable-package',
  '--env-file', '--package', '--python-platform', '--index', '--default-index', '--index-url',
  '--extra-index-url', '--find-links', '--index-strategy', '--keyring-provider', '--upgrade-package',
  '--upgrade-group', '--resolution', '--prerelease', '--prerelease-package', '--fork-strategy',
  '--exclude-newer', '--exclude-newer-package', '--no-sources-package', '--reinstall-package',
  '--link-mode', '--config-setting', '--config-settings-package', '--no-build-isolation-package',
  '--no-build-package', '--no-binary-package', '--cache-dir', '--refresh-package', '--python',
  '--color', '--allow-insecure-host', '--directory', '--project', '--config-file',
]);

function check(launcher, args) {
  // Python launchers must use the project lock. Extra dependencies escape it.
  if (['uvx', 'pipx run', 'uv tool run'].includes(launcher)) return false;
  if (launcher === 'uv run') {
    if (!['--locked', '--frozen'].includes(args[0])) return false;
    // Only scan uv options. After the executable, -w belongs to the application.
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--' || arg === '-' || !arg.startsWith('-')) break;
      if (/^--with(?:-editable|-requirements)?(?:=|$)/.test(arg)) return false;
      if (uvValueOptions.has(arg)) {
        i++;
      } else if (!arg.startsWith('--')) {
        // A value-taking short flag consumes the rest of its bundle or the next token.
        for (let index = 1; index < arg.length; index++) {
          const flag = arg[index];
          if (flag === 'w') return false;
          if ('pifPC'.includes(flag)) {
            if (index === arg.length - 1) i++;
            break;
          }
        }
      }
    }
    return true;
  }
  if (launcher.startsWith('pip')) {
    // Local editable project and requirements files are not bare registry installs.
    if (args[0] === '-e' && /^\.(?:\[[\w.,-]+\])?$/.test(args[1]) && args.length === 2) return true;
    const requirements = args[0] === '--require-hashes' ? args.slice(1) : args;
    if (requirements[0] === '-r') return requirements.length === 2 && /^[^-]/.test(requirements[1]);
    const packages = args.filter(a => !['--user', '--upgrade', '-U', '-q', '--quiet'].includes(a));
    return packages.length > 0 && packages.every(a => pythonPin.test(a));
  }
  if (launcher === 'npx' && args[0] === '--no-install') return /^[\w][\w.-]*$/.test(args[1] ?? '');
  // npm exec parses long package options even after the command name.
  // Only the separator passes them through to the application.
  if (launcher === 'npm exec' || launcher === 'npm x') {
    for (let i = 0; i < args.length && args[i] !== '--'; i++) {
      if (args[i] === '--package' && !npmPin.test(args[++i])) return false;
      if (args[i].startsWith('--package=') && !npmPin.test(args[i].slice(10))) return false;
    }
  }
  // Explicit package options can repeat. Stop at the executable so flags
  // such as the application's own -p (port) do not become package specs.
  let explicit = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['-y', '--yes'].includes(arg)) continue;
    if (arg === '--') return explicit || npmPin.test(args[i + 1]);
    if (/^(?:-p|--package)(?:=|$)/.test(arg)) {
      const spec = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i];
      if (!npmPin.test(spec)) return false;
      explicit = true;
      continue;
    }
    if (arg.startsWith('-')) return false;
    return explicit || npmPin.test(arg);
  }
  return explicit;
}

function violations(text) {
  const bad = [];
  // Match literal arguments in spawn/execFile/runCommand and MCP snippets.
  // An intervening env object is common. Do not cross another command key.
  const mcp = /"command"\s*:\s*"(npx|npm|bunx|bun|uvx|uv|pipx|pnpm|yarn)"\s*,(?:(?!"command"\s*:)[\s\S])*?"args"\s*:\s*\[([^\]]*)\]/g;
  const js = /["'](npx|npm|bunx|bun|uvx|uv|pipx|pnpm|yarn)["']\s*,\s*\[([^\]]*)\]/g;
  function normalize(_, name, args) {
    const values = [...args.matchAll(/(["'])(.*?)\1/g)].map(m => m[2]);
    return [name, ...values].join(' ') + ';';
  }
  const commands = text.replace(mcp, normalize).replace(js, normalize);
  const pattern = /\b(npx|npm (?:exec|x)|bunx|bun x|uvx|pnpm dlx|yarn dlx|pipx run|uv (?:tool )?run|pip3?\s+install)[ \t]+([^\n`;&|#)]+)/g;
  for (const m of commands.replace(/\\\r?\n/g, ' ').matchAll(pattern)) {
    const args = m[2].split(/\s+\d*>|["']\],?/)[0].trim().split(/\s+/).map(a => a.replace(/^['"]|['"]$/g, ''));
    if (m[1] === 'uvx' && /^\d*>/.test(args[0]) && /\bwhich $/.test(m.input.slice(0, m.index))) continue;
    if (!check(m[1], args)) bad.push(m[0].trim());
  }
  return bad;
}

const root = join(import.meta.dirname, '../../plugins/ork');
// Include new files before staging, but ignore local caches generated by tests.
const dirs = ['skills', 'agents', 'shared', 'workflows'];
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...dirs],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(file => file && !isDistExcluded(file));
for (const dir of dirs) assert(files.some(file => file.startsWith(dir + '/')), 'missing built ' + dir);
const problems = files.flatMap(file => violations(readFileSync(join(root, file), 'utf8')).map(cmd => file + ': ' + cmd));
assert.deepEqual(problems, [], 'Pin registry packages or use installed project tools');

const faults = [
  'npx tool', 'npx -y @scope/tool@latest', 'npx --yes tool@^1.2.3', 'bunx tool@1',
  'pip install -r requirements.txt extra-package', 'pip install -r', 'pipx run tool',
  'uvx tool', 'uvx tool==1.2.3', 'uv run tool', 'pip install requests', 'pip3 install -U foo>=1',
  'pip install good==1.0 bad', 'pip install good==1.0 \\\n bad', 'pnpm dlx tool',
  'npm exec -- tool', 'npm x tool', 'bun x tool', 'uv tool run tool',
  'uv run --locked -qw tool', 'uv run --frozen --project app -qwwheel python',
  'uv run --locked --color always -qw tool python',
  'uv run --locked -w tool python', 'npm exec tool@1.2.3 --package bad',
  'uv run --locked --with tool python', 'uv run --frozen --with=tool python',
  'npx -p good@1.2.3 -p bad tool', 'npm exec --package=good@1.2.3 --package bad -- tool',
  'npx -p good@1.2.3 --package=bad tool',
  '{"command":"npx","env":{"KEY":"value"},"args":["-y","bad"]}',
  '{"command":"npm","disabled":false,"args":["exec","--","bad"]}',
  "spawn('npx', ['-y', 'tool'])", "execFile('npx', ['tool'])",
  '"command": "npx",\n"args": ["-y", "tool"]', 'runCommand("npx", ["tool", "install"])',
];
for (const fault of faults) assert.equal(violations(fault).length, 1, fault);
assert.deepEqual(violations('npm exec tool@1.2.3 --package=other@2.3.4 -- --package bad'), []);
assert.deepEqual(violations('npm exec -- tool@1.2.3 && bun x tool@1.2.3'), []);
assert.deepEqual(violations('npx -p good@1.2.3 --package=@scope/other@4.5.6 tool -p 8080'), []);
assert.deepEqual(violations("spawn('npx', ['tool@1.2.3'])"), []);
assert.deepEqual(violations('uv run --locked pytest'), []);
assert.deepEqual(violations('uv run --locked pytest -w'), []);
assert.deepEqual(violations('uv run --locked -p python3 pytest -qw'), []);
assert.deepEqual(violations('pip install -r requirements.txt && pip install --require-hashes -r deps.txt'), []);
assert.deepEqual(violations('npx --no-install jest && npx -y @scope/pkg@1.2.3 | pip install a==1.0 b==2.0'), []);
console.log(`PASS: ${files.length} shipped files checked, ${faults.length} planted faults rejected`);
