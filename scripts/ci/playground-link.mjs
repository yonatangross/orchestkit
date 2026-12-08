#!/usr/bin/env node
// Print a link that resolves today for each playground page of a PR.
//
// /lab/<slug>.html appears only after the PR merges AND a release deploys the
// site, so handing it out earlier is a 404. Until then, link the file at a
// commit sha: the PR head while open, the merge commit after. That link shows
// source: raw.githubusercontent.com serves text/plain, branch previews are off
// (docs/site/vercel.json), and third-party render proxies are not used here.
//
// This only prints. What the gate checks lives in .github/workflows/ci.yml.
//
// Env: PR_STATE (OPEN | MERGED), HEAD_REF, LINK_SHA, GITHUB_REPOSITORY,
//      GITHUB_STEP_SUMMARY (optional)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_ORIGIN } from '../../docs/site/scripts/lab-manifest.mjs';

export const labUrl = (slug) => `${SITE_ORIGIN}/lab/${slug}.html`;

/** True only when the page answers 200 now. A failed probe counts as not live. */
export async function isLive(url, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    return res.status === 200;
  } catch (error) {
    console.log(`::warning::Could not probe ${url}: ${error.message}`);
    return false;
  }
}

export function playgroundLink({ state, live, repo, sha, source, slug }) {
  // An open PR that edits a published page would show the OLD page at /lab/.
  if (state === 'MERGED' && live) return labUrl(slug);
  const file = source.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${repo}/blob/${sha}/${file}`;
}

/** Markdown lines for every manifest entry whose source sits in the branch dir. */
export async function describeLinks({ state, repo, sha, headRef, entries, probe = isLive }) {
  const dir = `docs/${headRef.replaceAll('/', '--')}/`;
  const mine = entries.filter((entry) => entry.source?.startsWith(dir));
  return Promise.all(
    mine.map(async (entry) => {
      const live = state === 'MERGED' && (await probe(labUrl(entry.slug)));
      const url = playgroundLink({ state, live, repo, sha, ...entry });
      if (live) return `- ${url}`;
      // Code span on purpose: the /lab/ address must not be clickable yet.
      const when = state === 'MERGED' ? 'after the next release' : 'after merge and a release';
      return `- ${url} (${when}: \`${labUrl(entry.slug)}\`)`;
    }),
  );
}

async function main(env) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const fragments = path.join(root, 'docs/site/lab-manifest');
  const entries = fs
    .readdirSync(fragments)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(fragments, name), 'utf8')));
  const lines = await describeLinks({
    state: env.PR_STATE,
    repo: env.GITHUB_REPOSITORY,
    sha: env.LINK_SHA,
    headRef: env.HEAD_REF,
    entries,
  });
  if (lines.length === 0) {
    console.log('::warning::No Lab entry for this branch, so there is no playground link to print.');
    return;
  }
  for (const line of lines) console.log(`::notice title=Playground link::${line.slice(2)}`);
  if (env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `## Playground link\n\n${lines.join('\n')}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.env);
}
