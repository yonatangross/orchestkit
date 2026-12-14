# `@yonatan-hq/analytics` — CI stub

Used when the real package can't be installed (e.g., feature-branch PRs where
`NPM_TOKEN` is repo-secret-branch-scoped to `main`/`dev` and isn't exposed to
PRs from other branches).

## How the swap happens

`docs/site/scripts/install-deps.sh` (used by `docs.yml`, Vercel and the
mdx-compile test) runs `bun install --frozen-lockfile` in `docs/site/`. When
the private GitHub Packages registry answers 401, it rewrites the
`@yonatan-hq/analytics` dependency to `file:../stubs/analytics-stub`, installs
against this local copy, and restores `package.json` and `bun.lock` on exit.
GitHub Actions, Vercel preview and development builds, and local installs with
`ORK_DOCS_LOCAL=1` may use the stub. Vercel production and any build that does
not identify itself refuse it and fail instead. Pushes to `main` have
the token, use the real package and emit real analytics.

## What's stubbed

- `HQAnalytics` React component — returns `null`
- `POST` / `OPTIONS` edge route handlers — return `204 No Content`

Both match the real package's export signatures so the Next.js build
compiles with zero further changes.

## When to update

Whenever the real `@yonatan-hq/analytics` package changes its exported
signatures in a way the consumer (`docs/site/`) depends on, mirror the new
shape here. The stub never needs behavior — only types + valid empty
implementations.
