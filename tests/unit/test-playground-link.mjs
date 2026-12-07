#!/usr/bin/env node
// The PR Playground job must not hand out a /lab/ link that 404s: the page
// exists only after merge AND a release deploy.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const script = join(root, 'scripts/ci/playground-link.mjs');
const { describeLinks, isLive } = await import(script);

const sha = 'c496df6676cf5afd00a56c90c84f8805c260eeb6';
const entry = { slug: 'lean-hooks-round3', source: 'docs/refactor--lean-hooks-round3/index.html' };
const pr = { repo: 'o/r', sha, headRef: 'refactor/lean-hooks-round3', entries: [entry] };
const blob = `https://github.com/o/r/blob/${sha}/docs/refactor--lean-hooks-round3/index.html`;
const lab = 'https://orchestkit.dev/lab/lean-hooks-round3.html';
const yes = async () => true;
const no = async () => false;
const one = async (args) => (await describeLinks({ ...pr, ...args }))[0];

// Open PR: the file at the sha, even if /lab/ already answers (old content).
for (const probe of [yes, no]) {
  const line = await one({ state: 'OPEN', probe });
  assert.ok(line.startsWith(`- ${blob} `), line);
  assert.ok(line.includes(`\`${lab}\``), line);
}

// Merged, release not deployed yet: still the file, never a clickable 404.
const waiting = await one({ state: 'MERGED', probe: no });
assert.ok(waiting.startsWith(`- ${blob} `), waiting);

// Merged and deployed: the live /lab/ URL.
assert.equal(await one({ state: 'MERGED', probe: yes }), `- ${lab}`);

// Only a 200 counts as live; a failed probe does not.
assert.equal(await isLive(lab, async () => ({ status: 200 })), true);
assert.equal(await isLive(lab, async () => ({ status: 404 })), false);
assert.equal(
  await isLive(lab, async () => {
    throw new Error('offline');
  }),
  false,
);

// Only this branch's pages; a sibling branch sharing the prefix is not one.
const sibling = { slug: 'x', source: 'docs/refactor--lean-hooks-round3-b/index.html' };
const lines = await describeLinks({ ...pr, state: 'OPEN', entries: [entry, sibling] });
assert.equal(lines.length, 1);

// The CLI against the real manifest, the way the workflow step runs it.
const work = mkdtempSync(join(tmpdir(), 'ork-playground-link-'));
try {
  const summary = join(work, 'summary.md');
  execFileSync(process.execPath, [script], {
    env: {
      ...process.env,
      PR_STATE: 'OPEN',
      HEAD_REF: pr.headRef,
      LINK_SHA: sha,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_STEP_SUMMARY: summary,
    },
  });
  assert.ok(readFileSync(summary, 'utf8').includes(blob), 'summary carries the sha link');
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('PASS: playground link (open, merged unreleased, merged live, probe, CLI)');
