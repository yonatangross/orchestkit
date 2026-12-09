#!/usr/bin/env node
// Tests for scripts/ci/alpha-sync.mjs: the branch `alpha` holds main's tree with
// plugins/ork/hooks/dist replaced by a fresh build, as one signed API commit per
// main commit, moved forward only. A re-run is a no-op, a run for a commit that is
// no longer the head of main changes nothing, a non-fast-forward or unsigned commit
// fails with no ref moved, a 401 or 403 is a failure and is not retried, and
// --check reports drift without writing.
//
// The fake Git Data API keeps real state and computes REAL tree ids with git in a
// scratch repo, so "the API tree id must equal the local one" runs against git.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../../scripts/ci/alpha-sync.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
void root;
const DIST = 'plugins/ork/hooks/dist';

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}\n  ${String(err.stack || err).split('\n').slice(0, 4).join('\n  ')}`);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'alpha-sync-test.'));
const repo = join(scratch, 'repo');
mkdirSync(repo);
const git = (args, { env, input } = {}) => execFileSync('git', args, { cwd: repo, env: env ?? process.env, input, stdio: ['pipe', 'pipe', 'pipe'] });
git(['init', '-q']);
git(['config', 'user.email', 'test@example.invalid']);
git(['config', 'user.name', 'test']);
git(['config', 'commit.gpgsign', 'false']);

function commitMain(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'main']);
  return git(['rev-parse', 'HEAD']).toString().trim();
}

function freshDist(files) {
  const dir = mkdtempSync(join(scratch, 'dist.'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function fakeApi(state) {
  const calls = [];
  const sha1 = (s) => createHash('sha1').update(s).digest('hex');
  const ancestors = (sha) => {
    const seen = new Set();
    const walk = (s) => { if (s && !seen.has(s)) { seen.add(s); for (const p of state.commits.get(s)?.parents ?? []) walk(p); } };
    walk(sha);
    return seen;
  };
  async function api(method, route, body, { allow = [] } = {}) {
    calls.push({ method, route, body });
    let m;
    if (method === 'GET' && (m = route.match(/^\/git\/ref\/heads\/(.+)$/))) {
      if (state.refs[m[1]]) return { object: { sha: state.refs[m[1]] } };
      if (allow.includes(404)) return { status: 404 };
      throw new Error(`GET ${route} -> HTTP 404`);
    }
    if (method === 'GET' && (m = route.match(/^\/git\/commits\/([0-9a-f]+)$/))) {
      const own = state.commits.get(m[1]);
      return { tree: { sha: own ? own.tree : git(['rev-parse', `${m[1]}^{tree}`]).toString().trim() } };
    }
    if (method === 'POST' && route === '/git/blobs') {
      return { sha: git(['hash-object', '-w', '--stdin'], { input: Buffer.from(body.content, 'base64') }).toString().trim() };
    }
    if (method === 'POST' && route === '/git/trees') {
      const dir = mkdtempSync(join(scratch, 'idx.'));
      const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
      git(['read-tree', body.base_tree], { env });
      for (const item of body.tree) {
        if (item.sha === null) git(['update-index', '--force-remove', item.path], { env });
        else git(['update-index', '--add', '--cacheinfo', `${item.mode},${item.sha},${item.path}`], { env });
      }
      return { sha: git(['write-tree', '--missing-ok'], { env }).toString().trim() };
    }
    if (method === 'POST' && route === '/git/commits') {
      const sha = sha1(JSON.stringify(body) + state.commits.size);
      state.commits.set(sha, { tree: body.tree, parents: body.parents, message: body.message });
      return { sha, verification: { verified: state.verified !== false, reason: state.verified === false ? 'unsigned' : 'valid' } };
    }
    if (method === 'POST' && route === '/git/refs') {
      state.refs[body.ref.replace('refs/heads/', '')] = body.sha;
      return { ref: body.ref, object: { sha: body.sha } };
    }
    if (method === 'PATCH' && (m = route.match(/^\/git\/refs\/heads\/(.+)$/))) {
      assert.equal(body.force, false, 'a ref move must never be forced');
      if (!ancestors(body.sha).has(state.refs[m[1]])) throw new Error(`PATCH ${route} -> HTTP 422: not a fast forward`);
      state.refs[m[1]] = body.sha;
      return { ref: `refs/heads/${m[1]}`, object: { sha: body.sha } };
    }
    throw new Error(`unexpected ${method} ${route}`);
  }
  return { api, calls };
}

const quiet = { sleep: async () => {}, log: () => {} };
const sha = commitMain({
  [`${DIST}/pretool.mjs`]: 'old pretool\n',
  [`${DIST}/stale.mjs`]: 'a bundle the build no longer makes\n',
  'plugins/ork/other.txt': 'untouched\n',
});
const treeAt = (rev) => git(['rev-parse', `${rev}^{tree}`]).toString().trim();
const lsDist = (rev) => git(['ls-tree', '-r', '--name-only', `${rev}:${DIST}`]).toString().trim().split('\n').sort();

await check('first run creates alpha: one verified commit, parent main, stale bundle removed, rest untouched', async () => {
  const state = { refs: { main: sha }, commits: new Map() };
  const { api, calls } = fakeApi(state);
  const dist = freshDist({ 'pretool.mjs': 'new pretool\n', 'posttool.mjs': 'new posttool\n', 'pretool.mjs.map': 'ignored\n', 'pretool.d.ts': 'ignored\n' });
  assert.equal(await run(['--repo', 'o/r', '--source-sha', sha, '--dist-dir', dist], { ...quiet, api, git }), 0);
  const tip = state.refs.alpha;
  const commit = state.commits.get(tip);
  assert.deepEqual(commit.parents, [sha]);
  const files = git(['ls-tree', '-r', '--name-only', commit.tree]).toString().trim().split('\n');
  assert.ok(files.includes('plugins/ork/other.txt'), 'files outside the bundle directory are main\'s');
  assert.ok(files.includes(`${DIST}/posttool.mjs`));
  assert.ok(!files.includes(`${DIST}/stale.mjs`), 'a bundle the fresh build lacks is removed');
  assert.ok(!files.some((f) => f.endsWith('.map') || f.endsWith('.d.ts')), 'maps and declarations are not shipped');
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);
});

await check('a re-run for the same main commit is a no-op', async () => {
  const state = { refs: { main: sha }, commits: new Map() };
  const { api, calls } = fakeApi(state);
  const dist = freshDist({ 'pretool.mjs': 'new pretool\n' });
  const args = ['--repo', 'o/r', '--source-sha', sha, '--dist-dir', dist];
  assert.equal(await run(args, { ...quiet, api, git }), 0);
  const tip = state.refs.alpha;
  const before = calls.length;
  assert.equal(await run(args, { ...quiet, api, git }), 0);
  assert.equal(state.refs.alpha, tip);
  assert.equal(calls.slice(before).filter((c) => c.method !== 'GET').length, 0, 'a no-op writes nothing');
});

const sha2 = commitMain({ 'plugins/ork/other.txt': 'changed on main\n' });

await check('a later main commit adds a merge commit [previous tip, main] by fast-forward', async () => {
  const state = { refs: { main: sha }, commits: new Map() };
  const { api } = fakeApi(state);
  const dist = freshDist({ 'pretool.mjs': 'new pretool\n' });
  await run(['--repo', 'o/r', '--source-sha', sha, '--dist-dir', dist], { ...quiet, api, git });
  const first = state.refs.alpha;
  state.refs.main = sha2;
  assert.equal(await run(['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', freshDist({ 'pretool.mjs': 'newer pretool\n' })], { ...quiet, api, git }), 0);
  const tip = state.refs.alpha;
  assert.notEqual(tip, first);
  assert.deepEqual(state.commits.get(tip).parents, [first, sha2]);
  assert.deepEqual(lsDist(state.commits.get(tip).tree), ['pretool.mjs']);
});

await check('a run for a commit that is no longer the head of main changes nothing', async () => {
  const state = { refs: { main: sha2 }, commits: new Map() };
  const { api, calls } = fakeApi(state);
  assert.equal(await run(['--repo', 'o/r', '--source-sha', sha, '--dist-dir', freshDist({ 'pretool.mjs': 'x\n' })], { ...quiet, api, git }), 0);
  assert.equal(state.refs.alpha, undefined);
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
});

await check('a non-fast-forward fails with the ref where it was, and is retried once', async () => {
  const state = { refs: { main: sha2 }, commits: new Map() };
  const { api } = fakeApi(state);
  const stranger = 'f'.repeat(40);
  state.commits.set(stranger, { tree: treeAt(sha), parents: [] });
  state.refs.alpha = stranger;
  const logs = [];
  const code = await run(['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', freshDist({ 'pretool.mjs': 'z\n' })], { sleep: async () => {}, log: (l) => logs.push(l), api, git });
  assert.equal(code, 0, 'the created commit has the tip as a parent, so this is a fast-forward');
  const state2 = { refs: { main: sha2, alpha: stranger }, commits: new Map([[stranger, { tree: treeAt(sha), parents: [] }]]) };
  const { api: api2 } = fakeApi(state2);
  const realPost = api2;
  const sabotaged = async (method, route, body, opts) => (method === 'POST' && route === '/git/commits' ? { ...(await realPost(method, route, { ...body, parents: [sha2] }, opts)) } : realPost(method, route, body, opts));
  const logs2 = [];
  const code2 = await run(['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', freshDist({ 'pretool.mjs': 'z\n' })], { sleep: async () => {}, log: (l) => logs2.push(l), api: sabotaged, git });
  assert.equal(code2, 1, 'a commit that does not descend from the tip is rejected');
  assert.equal(state2.refs.alpha, stranger, 'the ref did not move');
  assert.ok(logs2.some((l) => l.includes('retrying')), 'one retry');
  assert.ok(logs2.some((l) => l.startsWith('::error::')));
});

await check('an unsigned commit fails and no ref is touched', async () => {
  const state = { refs: { main: sha2 }, commits: new Map(), verified: false };
  const { api } = fakeApi(state);
  assert.equal(await run(['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', freshDist({ 'pretool.mjs': 'u\n' })], { ...quiet, api, git }), 1);
  assert.equal(state.refs.alpha, undefined);
});

await check('a dist directory without pretool.mjs fails: the build did not run', async () => {
  const state = { refs: { main: sha2 }, commits: new Map() };
  const { api } = fakeApi(state);
  assert.equal(await run(['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', freshDist({ 'agent.mjs': 'x\n' })], { ...quiet, api, git }), 1);
  assert.equal(state.refs.alpha, undefined);
});

await check('--check: drift exits 3 and writes nothing, an alpha that matches exits 0', async () => {
  const state = { refs: { main: sha2 }, commits: new Map() };
  const { api, calls } = fakeApi(state);
  const dist = freshDist({ 'pretool.mjs': 'fresh\n' });
  const args = ['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', dist, '--check'];
  assert.equal(await run(args, { ...quiet, api, git }), 3, 'no alpha branch at all is drift');
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  assert.equal(await run(args.slice(0, -1), { ...quiet, api, git }), 0);
  assert.equal(await run(args, { ...quiet, api, git }), 0, 'in sync after a sync');
  state.commits.set('e'.repeat(40), { tree: treeAt(sha), parents: [] });
  state.refs.alpha = 'e'.repeat(40);
  assert.equal(await run(args, { ...quiet, api, git }), 3, 'a branch with stale bundles is drift');
});

await check('a 403 from GitHub is a failure that names the missing grant and is not retried', async () => {
  let hits = 0;
  const server = createServer((req, res) => { hits++; res.writeHead(403, { 'content-type': 'application/json' }); res.end('{"message":"Resource not accessible by integration"}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const old = { url: process.env.GITHUB_API_URL, token: process.env.GH_TOKEN };
  process.env.GITHUB_API_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.GH_TOKEN = 'test-token';
  try {
    const logs = [];
    const code = await run(['--repo', 'o/r', '--source-sha', sha2, '--dist-dir', freshDist({ 'pretool.mjs': 'x\n' })], { sleep: async () => {}, log: (l) => logs.push(l), git });
    assert.equal(code, 1);
    assert.equal(hits, 1, 'a 403 is not retried');
    assert.ok(logs.some((l) => l.includes('Release Bot') && l.includes('contents write')), logs.join('\n'));
  } finally {
    server.close();
    process.env.GITHUB_API_URL = old.url ?? '';
    if (old.url === undefined) delete process.env.GITHUB_API_URL;
    process.env.GH_TOKEN = old.token ?? '';
    if (old.token === undefined) delete process.env.GH_TOKEN;
  }
});

await check('bad arguments fail', async () => {
  for (const argv of [[], ['--repo', 'o/r', '--source-sha', 'abc', '--dist-dir', '/x'], ['--repo', 'o/r', '--source-sha', sha, '--dist-dir', '/x', '--nope', '1']]) {
    assert.equal(await run(argv, { ...quiet, api: async () => ({}), git }), 1);
  }
});

rmSync(scratch, { recursive: true, force: true });
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
