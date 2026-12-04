#!/usr/bin/env node
// A `<!-- remove-after: YYYY-MM-DD ... -->` marker in a skill or agent file is a promise to
// delete the text around it. Nothing read the marker, so the promise only held if somebody
// remembered. This test reads it: once the date has passed, CI is red until the text (and the
// marker) is removed or the date is deliberately moved.
//
// Found by the 2026-12-04 agent-text audit: two markers dated 2026-12-14 had no check behind them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const MARKER = /remove-after:\s*(\S*)/g;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})[.,]?$/;

export function expired(text, today) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(MARKER)) {
      const d = ISO_DATE.exec(m[1]);
      if (!d) out.push({ line: i + 1, problem: `unreadable date "${m[1]}" (want YYYY-MM-DD)` });
      else if (`${d[1]}-${d[2]}-${d[3]}` < today) out.push({ line: i + 1, problem: `expired on ${d[1]}-${d[2]}-${d[3]}` });
    }
  });
  return out;
}

// The check must be able to fail, and must not fail early.
assert.equal(expired('<!-- remove-after: 2026-12-14, note -->', '2026-12-14').length, 0, 'the named day itself is still allowed');
assert.equal(expired('<!-- remove-after: 2026-12-14, note -->', '2026-12-15').length, 1, 'the day after is expired');
assert.equal(expired('<!-- remove-after: 2026-12-14. note -->', '2027-01-01').length, 1, 'a trailing full stop still parses');
assert.equal(expired('<!-- remove-after: soon -->', '2026-01-01').length, 1, 'an unreadable date is a failure, not a pass');
assert.equal(expired('no marker here', '2099-01-01').length, 0);

const today = process.env.ORK_TODAY ?? new Date().toISOString().slice(0, 10);
assert.match(today, /^\d{4}-\d{2}-\d{2}$/, 'ORK_TODAY must be YYYY-MM-DD');
const files = execFileSync('git', ['ls-files', 'src/skills', 'src/agents', 'src/rules', 'src/shared'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter((f) => /\.(md|mdx)$/.test(f));
assert.ok(files.length > 100, `only ${files.length} files scanned: the sweep is not seeing the tree`);

let markers = 0;
const problems = [];
for (const f of files) {
  const text = readFileSync(join(root, f), 'utf8');
  markers += [...text.matchAll(MARKER)].length;
  for (const p of expired(text, today)) problems.push(`${f}:${p.line} ${p.problem}`);
}
if (problems.length) {
  console.error(`FAIL remove-after (today ${today}):\n  ` + problems.join('\n  '));
  process.exit(1);
}
console.log(`PASS remove-after: ${files.length} files, ${markers} marker(s), none expired as of ${today}`);
