#!/usr/bin/env node
// The release notes gate and the draft script, with fault arms: each broken
// notes file must fail the check, and the real 11.0.0 notes must pass it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNotes, releaseKind } from '../../scripts/ci/check-release-notes.mjs';
import { buildDraft, guessImpact, parseChangelogSection, seedNote } from '../../scripts/release-notes-draft.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const md = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf-8');
const real = (v) => JSON.parse(readFileSync(path.join(root, 'release-notes', `v${v}.json`), 'utf-8'));
let passed = 0;
const t = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

t('kinds', () => {
  assert.equal(releaseKind('11.0.0'), 'major');
  assert.equal(releaseKind('10.26.0'), 'minor');
  assert.equal(releaseKind('10.25.5'), 'patch');
});
for (const v of ['11.0.0', '10.25.5', '10.25.4']) {
  t(`real notes for ${v} pass`, () => assert.deepEqual(checkNotes({ version: v, changelogMd: md, notes: real(v) }), []));
}
t('major with no notes fails, patch with none passes', () => {
  assert.equal(checkNotes({ version: '11.0.0', changelogMd: md, notes: null }).length, 1);
  assert.deepEqual(checkNotes({ version: '10.25.5', changelogMd: md, notes: null }), []);
});
const fault = (name, mutate, expect) => t(`fault arm: ${name}`, () => {
  const n = structuredClone(real('11.0.0'));
  mutate(n);
  const p = checkNotes({ version: '11.0.0', changelogMd: md, notes: n });
  assert.ok(p.some((x) => expect.test(x)), `expected ${expect}, got ${JSON.stringify(p)}`);
});
fault('draft is not published', (n) => { n.reviewed = false; }, /not reviewed/);
fault('measured slot missing', (n) => { delete n.measured; }, /measured/);
fault('a PR has no entry', (n) => { delete n.entries['5665']; }, /#5665.*no entry/);
fault('an entry names a PR not in the release', (n) => { n.entries['9999'] = { impact: 'hood' }; }, /9999/);
fault('notice without a do line', (n) => { n.entries['5665'].do = ''; }, /5665.*do/);
fault('breaking item lost', (n) => { delete n.breaking; }, /BREAKING/);
fault('breaking item without check', (n) => { n.breaking[0].check = ''; }, /check/);
fault('major summary short', (n) => { n.summary.pop(); }, /summary/);
fault('hooks count not measured', (n) => { n.counts.metrics[0].status = 'not-measured'; }, /measured counts/);
fault('em dash in prose', (n) => { n.entries['5665'].note = 'a — b'; }, /dash/);
fault('lead names no entry', (n) => { n.lead = '1'; }, /lead #1/);
fault('bad impact word', (n) => { n.entries['5665'].impact = 'loud'; }, /impact/);

t('draft script: parses the 11.0.0 section, guesses impact, never publishes', () => {
  const section = parseChangelogSection(md, '11.0.0');
  assert.equal(section.items.length, 13);
  assert.equal(section.breaking.length, 1);
  const d = buildDraft({ version: '11.0.0', section, bodies: { 5665: '## What\n\nOrchestKit hooks go from 129 to 6.\n\n## Kept' } });
  assert.equal(d.reviewed, false);
  assert.equal(d.entries['5665'].note, 'OrchestKit hooks go from 129 to 6.');
  assert.equal(d.entries['5665'].do, '');
  assert.equal(guessImpact({ heading: 'CI/CD' }), 'hood');
  assert.equal(guessImpact({ heading: 'Features' }), 'notice');
  assert.equal(seedNote(''), '');
  // a draft fails the gate: it is not reviewed and its do lines are empty
  assert.ok(checkNotes({ version: '11.0.0', changelogMd: md, notes: d }).length > 0);
});

console.log(`release notes: ${passed} passed, 0 failed`);
