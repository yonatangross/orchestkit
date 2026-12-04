---
paths:
  - "docs/site/**"
---

# Docs Site Deploy

Production builds on `main` are release-only (#5475). A docs fix merged to `main` stays invisible
until the next release commit unless the merge subject says otherwise. The gate is
`docs/site/scripts/vercel-ignore.sh`, run by `ignoreCommand` in `docs/site/vercel.json`.

## What builds `main`
- Subject starts `chore(main): release ` or `chore(release): pin stable channel to `.
- Subject (first line) contains `[deploy]`. The body does not count.
- A redeploy of the already deployed SHA, or `version.txt` changed since the deployed SHA.
- Everything else is skipped, including dependency bumps.

## Make a docs change live before the next release
1. Put `[deploy]` in the PR title, e.g. `docs(site): fix agent counts [deploy]`. Squash merge uses the
   title as the subject, so the marker must survive in it.
2. The PR needs a real diff. An empty `[deploy]` PR fails version-check.
3. After the merge, `git log origin/main -1 --format=%s` must still show `[deploy]`.
4. Verify on the live site with a sentence the PR changed:
   `curl -s https://orchestkit.dev/docs/<page> | grep -c '<changed sentence>'`
   Expect 1 or more. A stale answer with `x-vercel-cache: HIT` is not proof; retry after a minute.

## Do not
- Put this rule in `docs/site/CLAUDE.md` or root `CLAUDE.md` (byte cap; the site file is not playground inert).
- Request a build with an empty commit, or edit `vercel-ignore.sh` to build every `main` commit.
- Hand-edit the title at merge time without keeping `[deploy]`.
