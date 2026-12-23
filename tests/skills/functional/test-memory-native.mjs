#!/usr/bin/env node
// /ork:memory on native memory files: the remember verb and the search, load and
// status verbs read and write plain files, with no MCP server. Positive cases come
// first (a write must create a file and an index line, a search must find it); the
// refusals follow. Each fault arm breaks one rule and the test must notice.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownTemp } from '../../fixtures/own-temp.mjs';
import {
  WRITER, buildMemoryFile, findDuplicates, history, indexLine, load, parseMemoryFile, projectSlug,
  remember, resolveMemoryDir, search, status, upsertIndexLine,
} from '../../../src/skills/memory/scripts/native-memory.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const script = path.join(root, 'src/skills/memory/scripts/native-memory.mjs');
const work = ownTemp('native-memory-');
const fresh = () => mkdtempSync(path.join(work, 'case-'));
let passed = 0;
const t = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// ---- remember: positive ----
t('remember creates the file, the frontmatter and exactly one index line', () => {
  const dir = fresh();
  const r = remember({ dir, name: 'cursor pagination', description: 'We use cursor pagination for list endpoints', body: 'Offset broke at 1M rows', category: 'pagination', success: true });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'created');
  assert.equal(r.file, 'project_cursor-pagination.md');
  const f = parseMemoryFile(readFileSync(path.join(dir, r.file), 'utf-8'));
  assert.equal(f.meta.type, 'project');
  assert.equal(f.meta.writer, WRITER);
  assert.equal(f.meta.category, 'pagination');
  assert.equal(f.meta.outcome, 'success');
  assert.match(f.body, /Offset broke at 1M rows/);
  const idx = readFileSync(path.join(dir, 'MEMORY.md'), 'utf-8').trim().split('\n');
  assert.equal(idx.length, 1);
  assert.match(idx[0], /^- \[cursor pagination\]\(project_cursor-pagination\.md\) · We use cursor pagination/);
});
t('a failed outcome is stored as feedback, a preference as user, an explicit type wins', () => {
  const dir = fresh();
  assert.equal(remember({ dir, name: 'a', description: 'raw sql in handlers hurt', failed: true }).type, 'feedback');
  assert.equal(remember({ dir, name: 'b', description: 'terse answers please', category: 'preference' }).type, 'user');
  assert.equal(remember({ dir, name: 'c', description: 'grafana board url', type: 'reference' }).type, 'reference');
});
t('updating our own file replaces it and keeps one index line', () => {
  const dir = fresh();
  remember({ dir, name: 'db choice', description: 'Postgres for the backend' });
  const r = remember({ dir, name: 'db choice', description: 'Postgres 17 for the backend' });
  assert.equal(r.action, 'updated');
  const idx = readFileSync(path.join(dir, 'MEMORY.md'), 'utf-8').trim().split('\n');
  assert.equal(idx.length, 1);
  assert.match(idx[0], /Postgres 17/);
});
t('the index keeps other lines and their order', () => {
  const out = upsertIndexLine('## Policy\n- [a](a.md) · one\n- [b](b.md) · two\n', 'a.md', '- [a](a.md) · changed');
  assert.equal(out, '## Policy\n- [a](a.md) · changed\n- [b](b.md) · two\n');
  assert.equal(upsertIndexLine('', 'x.md', '- [x](x.md) · y'), '- [x](x.md) · y\n');
});
t('an index line stays on one line and short', () => {
  const l = indexLine('f.md', 'title', `line one\nline two ${'x'.repeat(400)}`);
  assert.equal(l.includes('\n'), false);
  assert.ok(l.length <= 150);
});

// ---- remember: refusals ----
t('a file we did not write is refused, never overwritten', () => {
  const dir = fresh();
  writeFileSync(path.join(dir, 'project_mine.md'), '---\nname: project_mine\ndescription: hand written\nmetadata:\n  type: project\n---\n\nkeep me\n');
  const r = remember({ dir, name: 'mine', description: 'something else entirely' });
  assert.equal(r.ok, false);
  assert.equal(r.refused, 'not-ours');
  assert.match(readFileSync(path.join(dir, 'project_mine.md'), 'utf-8'), /keep me/);
});
t('a near duplicate is flagged and not written; --force writes it', () => {
  const dir = fresh();
  remember({ dir, name: 'cursor pagination', description: 'We use cursor pagination for list endpoints' });
  const r = remember({ dir, name: 'cursor paging rule', description: 'Cursor pagination for list endpoints' });
  assert.equal(r.refused, 'duplicate');
  assert.equal(r.duplicates[0].file, 'project_cursor-pagination.md');
  assert.equal(existsSync(path.join(dir, 'project_cursor-paging-rule.md')), false);
  assert.equal(remember({ dir, name: 'cursor paging rule', description: 'Cursor pagination for list endpoints', force: true }).ok, true);
});
t('bad input exits as a usage error', () => {
  const dir = fresh();
  assert.equal(remember({ dir, name: '', description: 'x' }).code, 2);
  assert.equal(remember({ dir, name: 'n', description: '' }).code, 2);
  assert.equal(remember({ dir, name: 'n', description: 'd', success: true, failed: true }).code, 2);
  assert.equal(remember({ dir, name: 'n', description: 'd', type: 'graph' }).code, 2);
});

// ---- search, load, status ----
t('search finds a stored memory by a word in its description and ranks the title above the body', () => {
  const dir = fresh();
  remember({ dir, name: 'pagination', description: 'cursor based paging', body: 'nothing else' });
  remember({ dir, name: 'logging', description: 'structured logs', body: 'pagination appears here once' });
  const r = search({ dir, query: 'pagination' });
  assert.equal(r.results.length, 2);
  assert.equal(r.results[0].name, 'project_pagination');
});
t('search honours --category, --limit, and an empty query lists the newest', () => {
  const dir = fresh();
  remember({ dir, name: 'one', description: 'alpha beta', category: 'database' });
  remember({ dir, name: 'two', description: 'alpha gamma', category: 'api' });
  assert.equal(search({ dir, query: 'alpha', category: 'api' }).results.length, 1);
  assert.equal(search({ dir, query: 'alpha', limit: 1 }).results.length, 1);
  assert.equal(search({ dir, query: '' }).results.length, 2);
});
t('a search with no match returns an empty list, not an error', () => {
  const dir = fresh();
  remember({ dir, name: 'one', description: 'alpha beta' });
  const r = search({ dir, query: 'zebra' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results, []);
});
t('load returns the index and a count; a missing dir is empty, not a crash', () => {
  const dir = fresh();
  remember({ dir, name: 'one', description: 'alpha beta' });
  const l = load({ dir });
  assert.equal(l.count, 1);
  assert.match(l.index, /\[one\]/);
  assert.deepEqual([load({ dir: path.join(dir, 'nope') }).count, load({ dir: path.join(dir, 'nope') }).index], [0, '']);
});
t('status reports files, types, owned count, unindexed files and dangling index lines', () => {
  const dir = fresh();
  remember({ dir, name: 'one', description: 'alpha beta' });
  writeFileSync(path.join(dir, 'user_stray.md'), '---\nname: user_stray\ndescription: stray\nmetadata:\n  type: user\n---\n\nx\n');
  writeFileSync(path.join(dir, 'MEMORY.md'), `${readFileSync(path.join(dir, 'MEMORY.md'), 'utf-8')}- [gone](gone.md) · missing\n`);
  const s = status({ dir });
  assert.equal(s.files, 2);
  assert.equal(s.ownedByUs, 1);
  assert.deepEqual(s.filesNotIndexed, ['user_stray.md']);
  assert.deepEqual(s.indexedButMissing, ['gone.md']);
  assert.equal(s.overBudget, false);
});
t('status flags an index over 200 lines', () => {
  const dir = fresh();
  writeFileSync(path.join(dir, 'MEMORY.md'), Array.from({ length: 201 }, (_, i) => `- [e${i}](e${i}.md) · x`).join('\n') + '\n');
  assert.equal(status({ dir }).overBudget, true);
});

t('history lists newest first with a date, and --since drops older files', () => {
  const dir = fresh();
  remember({ dir, name: 'old one', description: 'ancient decision text' });
  remember({ dir, name: 'new one', description: 'fresh decision words' });
  const old = new Date(Date.now() - 10 * 86400000);
  utimesSync(path.join(dir, 'project_old-one.md'), old, old);
  const all = history({ dir });
  assert.equal(all.results[0].name, 'project_new-one');
  assert.match(all.results[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(history({ dir, since: '7d' }).results.length, 1);
  assert.equal(history({ dir, since: '30d' }).results.length, 2);
  assert.equal(history({ dir, since: 'soon' }).code, 2);
});

// ---- where the directory is ----
t('directory order: --dir, then ORK_MEMORY_DIR, then autoMemoryDirectory, then the project default', () => {
  const home = fresh();
  const cwd = fresh();
  assert.equal(resolveMemoryDir({ dir: '/x/y', env: { ORK_MEMORY_DIR: '/z' }, home, cwd }), '/x/y');
  assert.equal(resolveMemoryDir({ env: { ORK_MEMORY_DIR: '/z' }, home, cwd }), '/z');
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/mem' }));
  assert.equal(resolveMemoryDir({ env: {}, home, cwd }), path.join(home, 'mem'));
  writeFileSync(path.join(home, '.claude', 'settings.json'), '{}');
  assert.equal(resolveMemoryDir({ env: {}, home, cwd, topLevel: '/Users/me/my.repo' }), path.join(home, '.claude', 'projects', '-Users-me-my-repo', 'memory'));
  assert.equal(resolveMemoryDir({ global: true, env: {}, home }), path.join(home, '.claude', 'memory'));
});
t('the project slug matches a real Claude Code folder name', () => {
  assert.equal(projectSlug('/Users/me/coding/acme/widgets'), '-Users-me-coding-acme-widgets');
});

// ---- the CLI end to end, no server anywhere ----
t('the CLI writes then finds a memory and exits 1 on a refusal', () => {
  const dir = fresh();
  const run = (...a) => { try { return { out: execFileSync('node', [script, ...a], { encoding: 'utf-8', env: { ...process.env, ORK_MEMORY_DIR: '' } }), code: 0 }; } catch (e) { return { out: e.stdout, code: e.status }; } };
  assert.equal(run('remember', '--dir', dir, '--name', 'jwt rule', '--description', 'validate jwt with a library', '--category', 'authentication').code, 0);
  const found = JSON.parse(run('search', '--dir', dir, 'jwt').out);
  assert.equal(found.results[0].file, 'project_jwt-rule.md');
  writeFileSync(path.join(dir, 'project_other.md'), 'plain file, no frontmatter');
  assert.equal(run('remember', '--dir', dir, '--name', 'other', '--description', 'brand new text').code, 1);
  assert.equal(run('nonsense').code, 2);
});

// ---- fault arms: break one rule, the checks above must notice ----
t('fault arm: a writer without the marker would overwrite (the marker is what protects)', () => {
  const text = buildMemoryFile({ name: 'x', description: 'd', type: 'project' });
  assert.match(text, /writer: ork-memory/);
  assert.equal(parseMemoryFile(text.replace('  writer: ork-memory\n', '')).meta.writer, undefined);
});
t('fault arm: unrelated memories do not collide', () => {
  const dir = fresh();
  remember({ dir, name: 'cursor pagination', description: 'We use cursor pagination for list endpoints' });
  assert.deepEqual(findDuplicates(dir, { name: 'project_logging', description: 'structured json logs only' }), []);
});

console.log(`memory native: ${passed} passed, 0 failed`);
