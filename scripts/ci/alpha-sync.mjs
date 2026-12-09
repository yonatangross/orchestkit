#!/usr/bin/env node
// scripts/ci/alpha-sync.mjs
//
// Keep the ork-alpha channel on fresh hook bundles. The bundles under
// plugins/ork/hooks/dist are rebuilt only when a release PR merges (#3578), so
// main's copy lags the hook source between releases. The ork-alpha marketplace
// entry installs plugins/ork from the branch `alpha`, and this script is what
// moves that branch: ONE commit per main commit whose tree is main's tree with
// plugins/ork/hooks/dist replaced by a fresh build.
//
// How it writes (the dist-sync.mjs pattern: no clone, no runner-side push):
//   1. The expected tree id is computed LOCALLY: a throwaway index starts from
//      main's tree, drops the bundle files that are gone, adds the fresh ones.
//   2. The blobs go up through the Git Data API, the tree is created on top of
//      main's tree (base_tree) and its id must equal the local one.
//   3. The commit has no author or committer, so GitHub signs it, and it must
//      come back verified. Parents are [previous alpha tip, main commit]: the
//      branch only moves forward (force=false), and every alpha commit names the
//      main commit it was built from.
//   4. A run whose tree already is alpha's tree changes nothing. A run for a
//      commit that is no longer the head of main changes nothing (a newer run
//      owns the branch), so an old run can never move alpha back.
//
// Usage: node alpha-sync.mjs --repo owner/name --source-sha <main sha>
//                            --dist-dir <fresh build> [--branch alpha] [--check]
// --check writes nothing: exit 3 when alpha does not hold a fresh build (drift).
// Env:   GH_TOKEN (Release Bot installation token, contents write on --repo),
//        GITHUB_API_URL (default https://api.github.com),
//        ALPHA_SYNC_RETRY_DELAY_MS (default 15000; tests set 0).
// Exit:  0 synced, already in sync, or skipped; 1 failed (a 401 or 403 included, never success);
//        3 drift found by --check.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TARGET = 'plugins/ork/hooks/dist';
/** What the release rebuild leaves out of the shipped bundles (release-please.yml rsync). */
export const EXCLUDED = /\.(map|d\.ts|d\.mts)$/;

export class FatalError extends Error {}

export function parseArgs(argv) {
  const opts = { branch: 'alpha', check: false };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (flag === '--check') {
      opts.check = true;
      i -= 1;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new FatalError(`${flag} needs a value`);
    if (flag === '--repo') opts.repo = value;
    else if (flag === '--source-sha') opts.sourceSha = value;
    else if (flag === '--dist-dir') opts.distDir = value;
    else if (flag === '--branch') opts.branch = value;
    else throw new FatalError(`unknown option ${flag}`);
  }
  for (const key of ['repo', 'sourceSha', 'distDir']) if (!opts[key]) throw new FatalError(`missing --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
  if (!/^[0-9a-f]{40}$/.test(opts.sourceSha)) throw new FatalError(`--source-sha must be a 40 character sha, got ${JSON.stringify(opts.sourceSha)}`);
  return opts;
}

/** The fresh bundle files: name to bytes, the files the release would ship. */
export function freshFiles(distDir) {
  const out = new Map();
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    // The bundle directory is flat. A subdirectory would be left out of alpha without a word.
    if (!entry.isFile()) throw new FatalError(`${distDir}/${entry.name} is not a plain file; alpha-sync copies a flat directory`);
    if (EXCLUDED.test(entry.name)) continue;
    out.set(entry.name, readFileSync(join(distDir, entry.name)));
  }
  if (!out.has('pretool.mjs')) throw new FatalError(`${distDir} has no pretool.mjs; the build did not run`);
  return out;
}

/** The changes to main's bundle directory: files to add or replace, and files to delete. */
export function plan({ git, sourceSha, files }) {
  const have = new Map();
  const listing = git(['ls-tree', '-r', '-z', `${sourceSha}:${TARGET}`]).toString('utf8').split('\0').filter(Boolean);
  for (const rec of listing) {
    const m = rec.match(/^(\d{6}) blob ([0-9a-f]{40,64})\t(.+)$/);
    if (!m) throw new FatalError(`unexpected entry under ${TARGET}: ${JSON.stringify(rec)}`);
    have.set(m[3], { mode: m[1], sha: m[2] });
  }
  const put = [];
  for (const [name, bytes] of files) {
    const sha = git(['hash-object', '--stdin'], { input: bytes }).toString().trim();
    if (have.get(name)?.sha !== sha || have.get(name)?.mode !== '100644') put.push({ path: name, sha, bytes });
  }
  const drop = [...have.keys()].filter((name) => !files.has(name));
  return { put, drop };
}

/** The tree id git gives main's tree with the plan applied, without needing the new blobs. */
export function expectedTree({ git, sourceSha, put, drop }) {
  const dir = mkdtempSync(join(tmpdir(), 'ork-alpha-index-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    git(['read-tree', `${sourceSha}^{tree}`], { env });
    const lines = [
      ...drop.map((name) => `0 ${'0'.repeat(40)}\t${TARGET}/${name}\0`),
      ...put.map((f) => `100644 ${f.sha}\t${TARGET}/${f.path}\0`),
    ];
    if (lines.length) git(['update-index', '-z', '--index-info'], { env, input: lines.join('') });
    return git(['write-tree', '--missing-ok'], { env }).toString().trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function syncOnce({ api, git, sourceSha, distDir, branch = 'alpha', check = false, log = console.log }) {
  const head = await api('GET', '/git/ref/heads/main');
  if (head.object?.sha !== sourceSha && !check) {
    log(`::notice::${sourceSha} is no longer the head of main (${head.object?.sha}); a newer run owns ${branch}. Nothing to do.`);
    return { result: 'skipped' };
  }
  const { put, drop } = plan({ git, sourceSha, files: freshFiles(distDir) });
  const tree = expectedTree({ git, sourceSha, put, drop });
  log(`expected ${branch} tree ${tree}: ${put.length} bundle files to write, ${drop.length} to remove`);

  const current = await api('GET', `/git/ref/heads/${branch}`, undefined, { allow: [404] });
  const tip = current.status ? null : current.object.sha;
  if (check) {
    // Read only: does alpha hold the bundles a fresh build of this main commit gives?
    const tipTree = tip ? (await api('GET', `/git/commits/${tip}`)).tree.sha : null;
    const same = tipTree === tree;
    log(same ? `::notice::${branch} matches a fresh build (tree ${tree}).` : `::error::${branch} has drifted: it holds tree ${tipTree ?? 'none (no branch)'}, a fresh build of ${sourceSha} gives ${tree}.`);
    return { result: same ? 'in-sync' : 'drift', tree };
  }
  if (tip) {
    const tipTree = (await api('GET', `/git/commits/${tip}`)).tree.sha;
    if (tipTree === tree) {
      log(`::notice::${branch} already holds tree ${tree} (commit ${tip}); nothing to do.`);
      return { result: 'noop', commit: tip, tree };
    }
  }

  const items = [];
  for (const f of put) {
    const blob = await api('POST', '/git/blobs', { content: f.bytes.toString('base64'), encoding: 'base64' });
    if (blob.sha !== f.sha) throw new Error(`blob id mismatch for ${f.path}: local ${f.sha}, API ${blob.sha}`);
    items.push({ path: `${TARGET}/${f.path}`, mode: '100644', type: 'blob', sha: f.sha });
  }
  for (const name of drop) items.push({ path: `${TARGET}/${name}`, mode: '100644', type: 'blob', sha: null });
  const baseTree = git(['rev-parse', `${sourceSha}^{tree}`]).toString().trim();
  const made = items.length ? await api('POST', '/git/trees', { base_tree: baseTree, tree: items }) : { sha: baseTree };
  if (made.sha !== tree) throw new Error(`tree id mismatch: local ${tree}, API ${made.sha}; no commit made`);

  const message = `chore(alpha): hook bundles for main ${sourceSha.slice(0, 10)}\n\nSource: https://github.com/yonatangross/orchestkit/commit/${sourceSha}\n`;
  const commit = await api('POST', '/git/commits', { message, tree, parents: tip ? [tip, sourceSha] : [sourceSha] });
  const v = commit.verification || {};
  log(`created ${commit.sha} verified=${v.verified} reason=${v.reason}`);
  if (v.verified !== true) throw new Error(`GitHub did not sign ${commit.sha} (reason=${v.reason}); no ref touched`);

  if (tip) {
    const moved = await api('PATCH', `/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
    if (moved.object?.sha !== commit.sha) throw new Error(`PATCH ${branch} answered ${moved.object?.sha}, expected ${commit.sha}`);
  } else {
    const created = await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
    if (created.object?.sha !== commit.sha) throw new Error(`POST ${branch} answered ${created.object?.sha}, expected ${commit.sha}`);
  }
  log(`::notice::${branch} now at ${commit.sha} (tree ${tree}), built from main ${sourceSha}.`);
  return { result: 'synced', commit: commit.sha, tree };
}

export function makeApi(repo) {
  const base = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
  return async function api(method, route, body, { allow = [] } = {}) {
    const res = await fetch(`${base}/repos/${repo}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${process.env.GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (allow.includes(res.status)) return { status: res.status };
    // A 401 or 403 is the missing grant, not a flake: retrying cannot fix it, and it is never success.
    if (res.status === 401 || res.status === 403) {
      throw new FatalError(`${method} ${route || '/'} -> HTTP ${res.status}: the OrchestKit Release Bot has no contents write on ${repo} (an infra setting, not a code fault). ${text.slice(0, 200)}`);
    }
    if (!res.ok) throw new Error(`${method} ${route || '/'} -> HTTP ${res.status}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : {};
  };
}

export const realGit = (args, { env, input } = {}) => execFileSync('git', args, { env: env ?? process.env, input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'] });

export async function run(argv, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, api, git = realGit } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (!api && !process.env.GH_TOKEN) throw new FatalError('GH_TOKEN is not set');
  } catch (err) {
    log(`::error::alpha sync: ${err.message}`);
    return 1;
  }
  const client = api ?? makeApi(opts.repo);
  const delay = Number(process.env.ALPHA_SYNC_RETRY_DELAY_MS ?? 15000);
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await syncOnce({ ...opts, api: client, git, log });
      return out.result === 'drift' ? 3 : 0;
    } catch (err) {
      if (err instanceof FatalError || attempt >= 2) {
        log(`::error::alpha sync of ${opts.sourceSha} to ${opts.repo} failed${attempt > 1 ? ` after ${attempt} attempts` : ''}: ${err.message}`);
        return 1;
      }
      log(`::warning::alpha sync attempt ${attempt} failed: ${err.message}; retrying in ${delay / 1000}s.`);
      await sleep(delay);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await run(process.argv.slice(2)));
}
