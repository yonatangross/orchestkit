#!/usr/bin/env node
// Rule files are context cost. Two budgets, both ratchets (lower them, never raise them to
// clear a red run):
//
//   1. A rule file with no `paths:` frontmatter loads on EVERY session, exactly like CLAUDE.md,
//      but tests/performance/test-token-overhead.sh only measures CLAUDE.md. The always-loaded
//      rule files get their own byte ceiling here.
//   2. rules-meta.md says "keep each rule file under 50 lines". Nothing checked it, and two files
//      had already outgrown it. They are grandfathered at their current size; every other file,
//      and every new one, holds the 50-line cap.
//
// Found by the 2026-12-04 agent-text audit: the cap was prose, and prose did not hold.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const dir = join(root, '.claude', 'rules');

const MAX_LINES = 50;
const GRANDFATHERED = { 'hooks-development.md': 100, 'skill-authoring.md': 61 };
const ALWAYS_LOADED_MAX_BYTES = 900; // measured 815 on 2026-12-04, after the audit prune (was 4,501)

export function measure(files) {
  const problems = [];
  let alwaysLoaded = 0;
  for (const [name, text] of files) {
    const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    const cap = GRANDFATHERED[name] ?? MAX_LINES;
    if (lines > cap) problems.push(`${name}: ${lines} lines, cap ${cap}`);
    const frontmatter = text.startsWith('---\n') ? text.slice(4, text.indexOf('\n---', 4)) : '';
    const scoped = /^paths:/m.test(frontmatter);
    if (!scoped) alwaysLoaded += Buffer.byteLength(text);
  }
  if (alwaysLoaded > ALWAYS_LOADED_MAX_BYTES) {
    problems.push(`rule files with no paths: total ${alwaysLoaded} bytes, cap ${ALWAYS_LOADED_MAX_BYTES}`);
  }
  return { problems, alwaysLoaded };
}

// The check must be able to fail: prove it on fixtures before trusting a green run on the tree.
assert.deepEqual(measure([['a.md', 'x\n'.repeat(51)]]).problems, ['a.md: 51 lines, cap 50'], 'a 51-line file trips the line cap');
assert.deepEqual(measure([['a.md', 'x\n'.repeat(50)]]).problems, [], 'a 50-line file passes');
assert.deepEqual(measure([['a.md', '---\npaths:\n  - "x/**"\n---\n' + 'x\n'.repeat(40)]]).problems, [], 'a scoped 44-line file passes');
assert.equal(measure([['a.md', 'y'.repeat(ALWAYS_LOADED_MAX_BYTES + 1) + '\n']]).problems.length, 1, 'an oversized unscoped file trips the byte cap');
assert.equal(measure([['a.md', '---\npaths:\n  - "x/**"\n---\n' + 'y'.repeat(ALWAYS_LOADED_MAX_BYTES + 1) + '\n']]).problems.length, 0, 'a scoped file does not count toward the always-loaded budget');

const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]);
assert.ok(files.length > 0, 'found no rule files: the check would pass on an empty directory');
const { problems, alwaysLoaded } = measure(files);
for (const name of Object.keys(GRANDFATHERED)) {
  assert.ok(files.some(([f]) => f === name), `grandfathered ${name} no longer exists: delete its entry`);
}
if (problems.length) {
  console.error('FAIL rule-file budget:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`PASS rule-file budget: ${files.length} files, ${alwaysLoaded} always-loaded bytes (cap ${ALWAYS_LOADED_MAX_BYTES})`);
