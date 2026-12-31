#!/usr/bin/env node
// Plugin install scopes and unattended updates, for /ork:doctor (#5955, #5956).
// Read only: it reads plugin records and settings, and writes nothing.
//
// Which record Claude Code selects when one plugin is installed more than once
// was measured on 2026-12-23, on a release newer than the newest one this repo
// tracks (throwaway config dirs, session init event): the FIRST record in
// installed_plugins.json that applies to the folder. It is not local over
// project over user. That order only decides which settings file enables the
// plugin, and which record `claude plugin update` picks when --scope is
// omitted. A project or local record applies in its folder, and in git
// subfolders and linked worktrees of it. Selected is not loaded: a plugin that
// is off, or blocked by marketplace policy, does not load.
//
// OK is a claim that has to be proven. Every setting is read as a value or as
// "could not tell", a level that cannot be read is never skipped over to reach
// a lower one, and a case that is not simple prints UNOBSERVABLE.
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

// The native form also returns the letter case the file system holds.
function real(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

// 'dir', 'missing', or 'unknown' for anything else, a stat error included.
function folder(p) {
  if (!p) return 'unknown';
  try { return fs.statSync(p).isDirectory() ? 'dir' : 'unknown'; }
  catch (e) { return e.code === 'ENOENT' ? 'missing' : 'unknown'; }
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

// Settings, lowest precedence first. A linked worktree has two local files:
// per key the main checkout's wins, then the worktree's own (measured with the
// record order above). Below the root of a git work tree, which project and
// local files count differs by case (ordinary repo, linked worktree, home as
// the repo). This check does not model that: there, a key in any project or
// local file from the root down to this folder is in doubt. It never decides,
// so it never gives an OK or names a cause.
const inSubfolder = projectDir !== roots.top;
const folders = [];
for (let d = projectDir; ; d = path.dirname(d)) {
  folders.unshift(d);
  if (d === roots.top || path.dirname(d) === d) break;
}
const project = (root) => ['project', path.join(root, '.claude', 'settings.json'), inSubfolder];
const local = (root) => ['local', path.join(root, '.claude', 'settings.local.json'), inSubfolder];
const settings = [
  ['user', path.join(configDir, 'settings.json')],
  ...folders.map(project),
  ...folders.map(local),
  local(roots.main),
  ['managed', managedFile],
].map(([level, file, doubt = false]) => ({ level, file, doubt, ...readJson(file) }));
// One file can be listed twice (no worktree, or home as the project).
const layers = settings.filter((s, i) => settings.findIndex((o) => o.file === s.file) === i);

// Files this check does not merge, so their level is unreadable to it.
const mark = (level) => { for (const l of layers) if (l.level === level) l.state = 'broken'; };
try {
  if (fs.readdirSync(path.join(path.dirname(managedFile), 'managed-settings.d')).some((f) => f.endsWith('.json'))) mark('managed');
} catch (e) { if (e.code !== 'ENOENT') mark('managed'); }

const ALL = ['user', 'project', 'local', 'managed'];
// What a session in some other folder sees.
const EVERYWHERE = ['user', 'managed'];
const INVALID = Symbol('invalid');

// The value that wins by settings precedence, as {value, level}; null when no
// level sets it; {unknown: level} when a level that could decide is unreadable
// or in doubt.
// https://code.claude.com/docs/en/settings#settings-precedence
function setting(pick, levels = ALL) {
  for (const layer of [...layers].reverse()) {
    if (!levels.includes(layer.level) || layer.state === 'missing') continue;
    if (layer.state === 'broken') return { unknown: layer.level };
    const value = pick(layer.data);
    if (value === INVALID || (layer.doubt && value !== undefined)) return { unknown: layer.level };
    if (value !== undefined) return { value, level: layer.level };
  }
  return null;
}

// data[key], or data[key][inner]: undefined when absent, INVALID when a parent
// is not an object or the value fails the test.
function read(data, keys, valid) {
  let value = data;
  for (const key of keys) {
    if (!isObject(value)) return INVALID;
    if (!Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return valid(value) ? value : INVALID;
}
const isBool = (v) => typeof v === 'boolean';

// 'on' | 'off' | 'absent' | 'unknown', with the deciding level. A marketplace
// plugin with no entry at any level stays off.
function enablement(id) {
  const hit = setting((d) => read(d, ['enabledPlugins', id], isBool));
  if (!hit) return { state: 'absent' };
  if (hit.unknown) return { state: 'unknown', level: hit.unknown };
  return { state: hit.value ? 'on' : 'off', level: hit.level };
}

// Ids and versions go into commands the reader may paste, so anything outside
// this shape is not echoed.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const SCOPES = ['user', 'project', 'local', 'managed'];
const safeId = (id) => { const p = id.split('@'); return p.length === 2 && p.every((s) => NAME.test(s)); };
const safeVersion = (v) => (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,60}$/.test(v) ? v : 'unknown');
// SemVer 2.0.0: build metadata does not order, a prerelease sorts before its
// release. null when the string is not SemVer.
const NUM = '(0|[1-9]\\d*)';
const IDS = '[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*';
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-(${IDS}))?(?:\\+${IDS})?$`);
function semver(v) {
  const m = SEMVER.exec(v);
  if (!m) return null;
  const pre = m[4] ? m[4].split('.') : [];
  if (pre.some((p) => /^0\d+$/.test(p))) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre };
}
function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const [x, y] = [a.pre[i], b.pre[i]];
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.pre.length - b.pre.length;
}

const installedFile = path.join(pluginsDir, 'installed_plugins.json');
const installed = readJson(installedFile);

// id -> records that apply in this folder, in file order.
const applicable = new Map();
// Version 2 is the only record layout this check knows.
let recordsOk = installed.state === 'ok' && installed.data.version === 2 && isObject(installed.data.plugins);
if (!recordsOk) {
  cannot(`plugin records are ${installed.state === 'missing' ? 'missing' : 'not readable'}: ${installedFile}. Neither plugin scopes nor the guard move was checked.`);
} else {
  let odd = 0;
  let unclear = 0;
  for (const [id, records] of Object.entries(installed.data.plugins)) {
    if (!safeId(id) || !Array.isArray(records)) { odd++; continue; }
    const here = [];
    for (const r of records) {
      if (!isObject(r) || !SCOPES.includes(r.scope)) { odd++; continue; }
      if (r.scope === 'project' || r.scope === 'local') {
        if (typeof r.projectPath !== 'string') { odd++; continue; }
        const at = real(r.projectPath);
        if (!roots.folders.has(at)) {
          // A record for a folder between the repo root and here: not measured.
          if (projectDir.startsWith(at + path.sep) && at.startsWith(roots.top + path.sep)) unclear++;
          continue;
        }
      }
      here.push({ scope: r.scope, version: safeVersion(r.version), installPath: typeof r.installPath === 'string' ? r.installPath : '' });
    }
    if (here.length) applicable.set(id, here);
  }
  if (unclear) {
    recordsOk = false;
    cannot(`${unclear} records name a parent of this folder inside the repo, and whether they apply here was not measured.`);
  }
  if (odd) {
    recordsOk = false;
    cannot(`${odd} entries in ${installedFile} have an unexpected shape and were skipped.`);
  }
}

function checkScopes() {
  if (installed.state !== 'ok' || installed.data.version !== 2 || !isObject(installed.data.plugins)) return;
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
    const enabled = enablement(id);
    const running = records.find((r) => r.installPath && real(r.installPath) === ownRoot);
    let selects;
    if (enabled.state === 'off') {
      selects = `no copy loads, the plugin is disabled by ${enabled.level} settings`;
    } else if (enabled.state === 'absent') {
      selects = 'no copy loads, no settings level enables the plugin';
    } else if (enabled.state === 'unknown') {
      selects = `could not check (the ${enabled.level} settings could not be resolved)`;
    } else if (records.some((r) => r.scope === 'managed')) {
      selects = 'could not check (a managed copy is present, and its order was not measured)';
    } else if (folder(first.installPath) !== 'dir') {
      selects = `could not check (the ${first.scope} copy's folder is missing from the cache, or is not a folder)`;
    } else {
      selects = `Claude Code selects ${first.version} (${first.scope}), the first matching record (measured). Marketplace policy or folder trust can still keep it from loading`;
      if (running && running.version !== first.version) {
        selects += `; this session runs ${running.version} (${running.scope})`;
      }
    }
    warn(`plugin-scopes ${id}: installed here as ${list}. In this folder: ${selects}.`);

    // The order is certain only when every version is SemVer and two that
    // compare equal are the same string.
    const parsed = records.map((r) => semver(r.version));
    const certain = parsed.every(Boolean)
      && parsed.every((a, i) => parsed.every((b, k) => compare(a, b) !== 0 || records[i].version === records[k].version));
    const newest = certain ? [...parsed].sort(compare).pop() : null;
    const targets = records.filter((r, i) => !certain || compare(parsed[i], newest) < 0);
    const scopes = [...new Set(targets.map((r) => r.scope))];
    const own = scopes.filter((s) => s !== 'managed');
    if (own.length) {
      say(`  ${certain ? 'Update the older copy' : 'The version order is not certain, so update each copy'} (run in this folder, then restart or /reload-plugins):`);
      for (const s of own) say(`    claude plugin update ${id} --scope ${s}`);
      say('  A copy you do not need can be removed with `claude plugin uninstall`.');
    }
    if (scopes.includes('managed')) say('  The managed copy is set by your administrator; ask them to update it.');
  }
  if (!found && recordsOk) say('OK plugin-scopes: no plugin has two install records that apply to this folder.');
}

const ORK = 'ork@orchestkit';
const GUARDS = 'ork-guards@orchestkit';

// The environment switches: {state: 'off'|'on'|'unknown', why}. A settings
// `env` value overwrites the shell's, by settings precedence.
// https://code.claude.com/docs/en/settings-reference#env
// For other folders, a value that only this process has proves nothing: it may
// come from this project's settings or from this one terminal.
function envSwitch(levels) {
  let why = 'the auto-update environment variables could not be resolved';
  const get = (key) => {
    const hit = setting((d) => read(d, ['env', key], (v) => typeof v === 'string'), levels);
    if (hit) return hit.unknown ? null : hit.value;
    if (levels === ALL || !env[key]) return env[key] ?? '';
    why = `${key} is set in this session only, not in user or managed settings`;
    return null;
  };
  const [updates, updater, traffic, force] = ['DISABLE_UPDATES', 'DISABLE_AUTOUPDATER',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'FORCE_AUTOUPDATE_PLUGINS'].map(get);
  const unknown = () => ({ state: 'unknown', why });
  if ([updates, updater, traffic, force].includes(null)) return unknown();
  if (force === '1') return { state: 'on' };
  const off = updates === '1' || updater === '1' || traffic === '1';
  // The docs disagree on whether any value or only 1 counts for this one.
  if (!off) return traffic === '' ? { state: 'on' } : unknown();
  return ['', '0', 'false'].includes(force) ? { state: 'off' } : unknown();
}

// autoUpdate for the orchestkit marketplace: a settings declaration wins, then
// known_marketplaces.json, and a third-party marketplace defaults to off.
// https://code.claude.com/docs/en/plugins/loading#when-auto-update-runs
function declaredAutoUpdate(levels) {
  const hit = setting((d) => {
    if (d.extraKnownMarketplaces === undefined) return undefined;
    return read(d, ['extraKnownMarketplaces', 'orchestkit', 'autoUpdate'], isBool);
  }, levels);
  if (hit) {
    return hit.unknown
      ? { value: null, why: `the ${hit.unknown} settings could not be resolved` }
      // Whether a higher entry without the key hides this one is not documented.
      : !hit.value && layers.some((l) => l.state === 'ok' && levels.includes(l.level)
        && isObject(l.data.extraKnownMarketplaces?.orchestkit) && !Object.hasOwn(l.data.extraKnownMarketplaces.orchestkit, 'autoUpdate'))
        ? { value: null, why: 'one settings level declares orchestkit without autoUpdate' }
        : { value: hit.value, source: `extraKnownMarketplaces in ${hit.level} settings`, level: hit.level };
  }
  const known = readJson(path.join(pluginsDir, 'known_marketplaces.json'));
  const entry = known.state === 'ok' ? known.data.orchestkit : undefined;
  if (!isObject(entry)) return { value: null, why: 'known_marketplaces.json is missing, broken or has no orchestkit entry' };
  if (Object.hasOwn(entry, 'autoUpdate') && !isBool(entry.autoUpdate)) {
    return { value: null, why: 'autoUpdate in known_marketplaces.json is not true or false' };
  }
  return { value: entry.autoUpdate === true, source: 'known_marketplaces.json' };
}

// {on: true|false|null} for sessions that see these settings levels.
function autoUpdate(levels) {
  const declared = declaredAutoUpdate(levels);
  if (declared.value === false) return { on: false, ...declared };
  const switches = envSwitch(levels);
  if (switches.state === 'off') return { on: false, source: 'an environment variable' };
  if (declared.value === null) return { on: null, why: declared.why };
  if (switches.state === 'unknown') return { on: null, why: switches.why };
  return { on: true, ...declared };
}

// Why the guard hooks may not run, as {warn} or {cannot}; null when nothing
// read here stops them.
// https://code.claude.com/docs/en/settings-reference#disableallhooks
// https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly
function hooksBlock() {
  const forced = setting((d) => read(d, ['enabledPlugins', GUARDS], isBool), ['managed'])?.value === true;
  const all = setting((d) => read(d, ['disableAllHooks'], isBool));
  const only = setting((d) => read(d, ['allowManagedHooksOnly'], isBool), ['managed']);
  if (all?.unknown || only?.unknown) {
    return { cannot: `the ${all?.unknown || only.unknown} settings could not tell whether hooks are turned off` };
  }
  const key = all?.value ? `disableAllHooks in ${all.level} settings` : only?.value ? 'allowManagedHooksOnly in managed settings' : null;
  if (key) {
    return forced ? { cannot: `${key} is set, and whether the plugin is exempt as force-enabled was not measured` }
      : { warn: `hooks are turned off by ${key}` };
  }
  const elsewhere = layers.some((l) => l.state === 'ok' && l.data.disableAllHooks !== undefined && l.data.disableAllHooks !== false);
  return elsewhere ? { cannot: 'a lower settings level sets disableAllHooks, and a higher one undoes it' } : null;
}

// OK only when every condition read here is proven.
function checkGuards(guards) {
  const enabled = enablement(GUARDS);
  const needed = guards.some((r) => r.scope === 'managed') ? guards : guards.slice(0, 1);
  const folders = needed.map((r) => folder(r.installPath));
  const hooks = hooksBlock();
  const policy = layers.some((l) => l.level === 'managed' && l.state === 'ok'
    && (l.data.strictKnownMarketplaces !== undefined || l.data.blockedMarketplaces !== undefined));
  const manifest = (r) => readJson(path.join(r.installPath, '.claude-plugin', 'plugin.json')).state === 'ok';
  if (enabled.state === 'unknown') {
    cannot(`guard-move: ork-guards is installed, but the ${enabled.level} settings could not be resolved, so it may be off.`);
  } else if (enabled.state !== 'on') {
    const why = enabled.state === 'off' ? `disabled by ${enabled.level} settings` : 'no settings level enables it';
    warn(`guard-move: ork-guards is installed but not on here (${why}). 13.0.0 moved the command guards from ork to it; to turn it on, run: /plugin enable ork-guards@orchestkit`);
  } else if (folders.includes('missing')) {
    warn('guard-move: ork-guards is enabled, but its folder is missing from the plugin cache, so its guards cannot run.');
  } else if (hooks?.warn) {
    warn(`guard-move: ork-guards is enabled, but ${hooks.warn}, so its guards do not run.`);
  } else if (folders.includes('unknown') || !needed.every(manifest)) {
    cannot('guard-move: ork-guards is enabled, but its cache path is not a readable plugin folder.');
  } else if (hooks) {
    cannot(`guard-move: ork-guards is installed and enabled, but ${hooks.cannot}.`);
  } else if (policy) {
    cannot('guard-move: ork-guards is installed and enabled, but managed settings restrict marketplaces and this check does not evaluate that.');
  } else {
    say('OK guard-move: ork-guards is installed and enabled for this folder, and no settings file read here turns hooks off. Folder trust, load errors and launch flags were not checked.');
  }
}

function checkGuardMove() {
  if (installed.state !== 'ok' || installed.data.version !== 2 || !isObject(installed.data.plugins)) return;
  const ork = applicable.get(ORK) || [];
  if (!ork.length) {
    if (recordsOk) say('OK guard-move: no install record of ork@orchestkit applies to this folder.');
    return;
  }
  const parsed = ork.map((r) => semver(r.version));
  // 13.0.0 and later have no guards. A 13.0.0 prerelease may or may not.
  const moved = (v) => v && v.core[0] >= 13 && (v.core[0] > 13 || !v.pre.length);
  if (!parsed.some((v) => v && v.core[0] < 13) && !parsed.every(moved)) {
    cannot('guard-move: the installed ork version does not say whether it still has the guards.');
    return;
  }

  const guards = applicable.get(GUARDS);
  if (guards) {
    checkGuards(guards);
    return;
  }

  // One such copy is enough: it may be the one that loads.
  if (parsed.some(moved)) {
    warn('guard-move: No command guards. OrchestKit 13.0.0 removed them from ork. To add them, run: /plugin install ork-guards@orchestkit');
    return;
  }

  const here = autoUpdate(ALL);
  const elsewhere = autoUpdate(EVERYWHERE);
  const on = here.on === true ? here : elsewhere.on === true ? elsewhere : null;
  if (!on) {
    const unclear = [here, elsewhere].find((v) => v.on === null);
    if (unclear) cannot(`guard-move: ${unclear.why}, so auto-update was not determined.`);
    else say(`OK guard-move: auto-update is off for the orchestkit marketplace (${here.source}). Other projects' settings were not read.`);
    return;
  }

  const where = here.on === true ? ''
    : ` for sessions in other folders${here.on === null ? ' (not determined for this one)' : ' (off for this one)'}`;
  warn(`guard-move: auto-update is on for the orchestkit marketplace${where} (${on.source}), ork is below 13.0.0 and ork-guards is not installed.`);
  say('  13.0.0 moved the built-in command guards to a separate plugin, ork-guards. Auto-update can bring 13.0.0 in without asking, and the guards go with it.');
  say('  On every machine that runs unattended, either:');
  say(`  - turn auto-update off: /plugin, Marketplaces, orchestkit${on.level ? `, and set autoUpdate to false in the ${on.level} settings declaration` : ''}. You then update ork by hand.`);
  say('  - or keep it on and add the guards: /plugin install ork-guards@orchestkit');
}

// Both marketplace names install a plugin called ork.
function checkSharedName() {
  const on = [ORK, 'ork-alpha@orchestkit'].filter((id) => applicable.has(id) && ['on', 'unknown'].includes(enablement(id).state));
  if (on.length > 1) warn('shared-name: ork and ork-alpha are both installed here, and both may be on. They share the /ork: commands. Keep only one enabled, choose it in /plugin.');
}

checkScopes();
checkSharedName();
checkGuardMove();
process.exit(warned ? 1 : unobserved ? 2 : 0);
