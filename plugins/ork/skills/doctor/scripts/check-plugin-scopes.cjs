#!/usr/bin/env node
// Plugin install scopes and unattended updates, for /ork:doctor (#5955, #5956).
// Read only: it reads plugin records and settings, and writes nothing.
//
// Which copy loads when one plugin is installed more than once was measured on
// Claude Code 2.1.357 (throwaway config dirs, session init event): the FIRST
// record in installed_plugins.json that applies to the folder. It is not
// local over project over user. That order only decides which settings file
// enables the plugin, and which record `claude plugin update` picks when
// --scope is omitted. A project or local record applies in its folder, and in
// git subfolders and linked worktrees of it.
//
// Usage:
//   check-plugin-scopes.cjs [--config-dir DIR] [--project-dir DIR]
//       [--managed-settings FILE]
// Defaults: $CLAUDE_CONFIG_DIR or ~/.claude, the current folder, the system
// managed-settings.json.
//
// Output is one line per finding: WARN, INFO, OK or UNOBSERVABLE. Only ids,
// scopes, versions and on/off facts are printed, never a settings value.
// Exit 0 nothing to fix. Exit 1 a warning. Exit 2 could not check (and no
// warning), so a missing or broken file is never reported as clean.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i += 2) {
  if (!['--config-dir', '--project-dir', '--managed-settings'].includes(args[i]) || !args[i + 1]) {
    console.error('usage: check-plugin-scopes.cjs [--config-dir D] [--project-dir D] [--managed-settings F]');
    process.exit(2);
  }
  opts[args[i].slice(2)] = args[i + 1];
}

const env = process.env;
const configDir = path.resolve(opts['config-dir'] || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const pluginsDir = env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(configDir, 'plugins');
const projectDir = real(opts['project-dir'] || process.cwd());
const managedFile = opts['managed-settings'] || (process.platform === 'darwin'
  ? '/Library/Application Support/ClaudeCode/managed-settings.json'
  : '/etc/claude-code/managed-settings.json');

let warned = false;
let unobserved = false;
const say = (line) => console.log(line);
const warn = (line) => { warned = true; say(`WARN ${line}`); };
const cannot = (line) => { unobserved = true; say(`UNOBSERVABLE ${line}`); };

function real(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// {state: 'ok'|'missing'|'broken', data}. A parse error message can quote file
// content, so it is dropped.
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { state: e.code === 'ENOENT' ? 'missing' : 'broken' };
  }
  try {
    const data = JSON.parse(text);
    return isObject(data) ? { state: 'ok', data } : { state: 'broken' };
  } catch {
    return { state: 'broken' };
  }
}

// The folders a project or local record may name and still apply here: this
// folder, its git work tree root, and the main checkout of a linked worktree.
function projectRoots(dir) {
  const roots = { folders: new Set([dir]), top: dir, main: dir };
  for (let d = dir; ; d = path.dirname(d)) {
    const dot = path.join(d, '.git');
    let stat = null;
    try { stat = fs.statSync(dot); } catch { /* not a repo root */ }
    if (stat) {
      roots.top = d;
      roots.main = d;
      if (stat.isFile()) {
        try {
          const gitDir = path.resolve(d, fs.readFileSync(dot, 'utf8').replace(/^gitdir:\s*/, '').trim());
          const common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
          if (path.basename(common) === '.git') roots.main = real(path.dirname(common));
        } catch { /* a submodule has no commondir: its own root only */ }
      }
      roots.folders.add(roots.top).add(roots.main);
      return roots;
    }
    if (path.dirname(d) === d) return roots;
  }
}

const roots = projectRoots(projectDir);

// Settings, lowest precedence first.
const settings = [
  ['user', path.join(configDir, 'settings.json')],
  ['project', path.join(roots.top, '.claude', 'settings.json')],
  ['local', path.join(roots.top, '.claude', 'settings.local.json')],
  ['managed', managedFile],
].map(([level, file]) => ({ level, file, ...readJson(file) }));
// A home folder used as the project reads the user file twice; keep the first.
const layers = settings.filter((s, i) => settings.findIndex((o) => o.file === s.file) === i);
const brokenSettings = layers.filter((s) => s.state === 'broken').map((s) => s.level);

// Highest-precedence value, as {value, level}.
function setting(pick) {
  for (const layer of [...layers].reverse()) {
    if (layer.state !== 'ok') continue;
    const value = pick(layer.data);
    if (value !== undefined) return { value, level: layer.level };
  }
  return null;
}

// Ids and versions go into commands the reader may paste, so anything outside
// this shape is not echoed.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const SCOPES = ['user', 'project', 'local', 'managed'];
const safeId = (id) => { const p = id.split('@'); return p.length === 2 && p.every((s) => NAME.test(s)); };
const safeVersion = (v) => (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,60}$/.test(v) ? v : 'unknown');
const semver = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)(-.*)?$/.exec(v); return m && [+m[1], +m[2], +m[3], m[4] ? 0 : 1]; };
const compare = (a, b) => { for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

const installedFile = path.join(pluginsDir, 'installed_plugins.json');
const installed = readJson(installedFile);

// id -> records that apply in this folder, in file order.
const applicable = new Map();
let recordsOk = installed.state === 'ok' && isObject(installed.data.plugins);
if (!recordsOk) {
  cannot(`plugin records are ${installed.state === 'missing' ? 'missing' : 'not readable'}: ${installedFile}. Neither plugin scopes nor the guard move was checked.`);
} else {
  let odd = 0;
  for (const [id, records] of Object.entries(installed.data.plugins)) {
    if (!safeId(id) || !Array.isArray(records)) { odd++; continue; }
    const here = [];
    for (const r of records) {
      if (!isObject(r) || !SCOPES.includes(r.scope)) { odd++; continue; }
      if (r.scope === 'project' || r.scope === 'local') {
        if (typeof r.projectPath !== 'string') { odd++; continue; }
        if (!roots.folders.has(real(r.projectPath))) continue;
      }
      here.push({ scope: r.scope, version: safeVersion(r.version), installPath: typeof r.installPath === 'string' ? r.installPath : '' });
    }
    if (here.length) applicable.set(id, here);
  }
  if (odd) {
    recordsOk = false;
    cannot(`${odd} entries in ${installedFile} have an unexpected shape and were skipped.`);
  }
}

function checkScopes() {
  if (installed.state !== 'ok' || !isObject(installed.data.plugins)) return;
  // The copy this script runs from, when it runs from an installed plugin.
  const ownRoot = real(path.join(__dirname, '..', '..', '..'));
  let found = false;
  for (const [id, records] of applicable) {
    if (records.length < 2) continue;
    found = true;
    const list = records.map((r) => `${r.scope} ${r.version}`).join(', ');
    const versions = new Set(records.map((r) => r.version));
    if (versions.size === 1 && !versions.has('unknown')) {
      say(`INFO plugin-scopes ${id}: installed ${records.length} times here (${list}), same version.`);
      continue;
    }

    const first = records[0];
    const enabled = setting((d) => (isObject(d.enabledPlugins) ? d.enabledPlugins[id] : undefined));
    const running = records.find((r) => r.installPath && real(r.installPath) === ownRoot);
    let loads;
    if (enabled && enabled.value === false) {
      loads = `none, the plugin is disabled by ${enabled.level} settings`;
    } else if (records.some((r) => r.scope === 'managed')) {
      loads = 'could not check (a managed copy is present, and its order was not measured)';
      unobserved = true;
    } else if (!first.installPath || !fs.existsSync(first.installPath)) {
      loads = `could not check (the ${first.scope} copy's folder is missing from the cache)`;
      unobserved = true;
    } else {
      loads = `${first.version} (${first.scope}), the first matching record`;
      if (running && running.version !== first.version) {
        loads += `; this session still runs ${running.version} (${running.scope})`;
      }
    }
    warn(`plugin-scopes ${id}: installed here as ${list}. Loads in this folder: ${loads}.`);

    const parsed = records.map((r) => semver(r.version));
    const newest = parsed.every(Boolean) ? [...parsed].sort(compare).pop() : null;
    const stale = records.filter((r, i) => !newest || compare(parsed[i], newest) !== 0);
    const scopes = [...new Set(stale.map((r) => r.scope))];
    const own = scopes.filter((s) => s !== 'managed');
    if (own.length) {
      say(`  ${newest ? 'Update the older copy' : 'Versions cannot be ordered, so update each copy'} (run in this folder, then restart or /reload-plugins):`);
      for (const s of own) say(`    claude plugin update ${id} --scope ${s}`);
      say('  Or remove that copy:');
      for (const s of own) {
        const note = s === 'project' ? '   # edits the shared .claude/settings.json' : s === 'user' ? '   # removes it for your other folders too' : '';
        say(`    claude plugin uninstall ${id} --scope ${s}${note}`);
      }
    }
    if (scopes.includes('managed')) say('  The managed copy is set by your administrator; ask them to update it.');
  }
  if (!found && recordsOk) say('OK plugin-scopes: no plugin is installed more than once for this folder.');
}

const ORK = 'ork@orchestkit';
const GUARDS = 'ork-guards@orchestkit';

function checkGuardMove() {
  if (installed.state !== 'ok' || !isObject(installed.data.plugins)) return;
  const ork = applicable.get(ORK) || [];
  const majors = ork.map((r) => { const v = semver(r.version); return v ? v[0] : null; });
  if (!ork.length) {
    if (recordsOk) say('OK guard-move: ork from the orchestkit marketplace is not installed for this folder.');
    return;
  }
  if (!majors.some((m) => m !== null && m < 13)) {
    if (majors.includes(null)) cannot('guard-move: the installed ork version is not readable.');
    else say('OK guard-move: ork is already 13 or newer, so this check of the coming move does not apply.');
    return;
  }

  const enabled = setting((d) => (isObject(d.enabledPlugins) ? d.enabledPlugins[GUARDS] : undefined));
  if (applicable.has(GUARDS) && !(enabled && enabled.value === false)) {
    say('OK guard-move: ork-guards is installed.');
    return;
  }

  if (brokenSettings.length) {
    cannot(`guard-move: ${brokenSettings.join(', ')} settings are not readable JSON, so auto-update was not determined.`);
    return;
  }

  // Environment switches. Only the process and the user or managed env blocks
  // count: a project's block does not cover sessions in other folders.
  const envBlocks = [env, ...layers.filter((s) => s.state === 'ok' && (s.level === 'user' || s.level === 'managed') && isObject(s.data.env)).map((s) => s.data.env)];
  const has = (key, test) => envBlocks.some((b) => test(String(b[key] ?? '')));
  const off = has('DISABLE_UPDATES', (v) => v === '1') || has('DISABLE_AUTOUPDATER', (v) => v === '1')
    || has('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', (v) => v !== '');
  if (off && !has('FORCE_AUTOUPDATE_PLUGINS', (v) => v === '1')) {
    say('OK guard-move: plugin auto-update is turned off by an environment variable.');
    return;
  }

  // autoUpdate: a settings declaration wins, then known_marketplaces.json, and
  // a third-party marketplace defaults to off.
  const declared = setting((d) => {
    const entry = isObject(d.extraKnownMarketplaces) ? d.extraKnownMarketplaces.orchestkit : undefined;
    return isObject(entry) && typeof entry.autoUpdate === 'boolean' ? entry.autoUpdate : undefined;
  });
  let auto;
  let source;
  if (declared) {
    auto = declared.value;
    source = `extraKnownMarketplaces in ${declared.level} settings`;
  } else {
    const known = readJson(path.join(pluginsDir, 'known_marketplaces.json'));
    if (known.state !== 'ok' || !isObject(known.data.orchestkit)) {
      cannot('guard-move: known_marketplaces.json is missing, broken or has no orchestkit entry, so auto-update was not determined.');
      return;
    }
    auto = known.data.orchestkit.autoUpdate === true;
    source = 'known_marketplaces.json';
  }
  if (!auto) {
    say(`OK guard-move: auto-update is off for the orchestkit marketplace (${source}).`);
    return;
  }

  warn(`guard-move: auto-update is on for the orchestkit marketplace (${source}), ork is below 13.0.0 and ork-guards is not installed.`);
  say('  13.0.0 moves the built-in command guards to a separate plugin, ork-guards. Auto-update can bring 13.0.0 in without asking, and the guards go with it.');
  say('  When this ork version shipped, ork-guards was not released, so there is no install command here. Either:');
  say(`  - turn auto-update off: /plugin, Marketplaces, orchestkit${declared ? `, and set autoUpdate to false in the ${declared.level} settings declaration` : ''}. You then update ork by hand.`);
  say('  - or keep it on and plan to install ork-guards as soon as it is released, on every machine that runs unattended.');
}

checkScopes();
checkGuardMove();
process.exit(warned ? 1 : unobserved ? 2 : 0);
