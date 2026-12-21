---
title: claude --bare auth is broken — never use it in CI
impact: HIGH
impactDescription: Prevents silent CI failures from claude --bare ignoring all auth credentials
tags: [ci, auth, claude-code, headless, bare]
---

# Rule: `claude --bare` auth is broken — never use it in CI

**Status**: confirmed CC 2.1.81–2.1.143 · upstream bug filed [anthropics/claude-code#60155](https://github.com/anthropics/claude-code/issues/60155) · prior incident [orchestkit#1629](https://github.com/yonatangross/orchestkit/issues/1629)

## The trap

The `--bare` flag's `--help` text promises:

> Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper via --settings (OAuth and keychain are never read).

**All three documented paths fail.** Every invocation in `--bare` mode returns:

```
{"is_error":true, "result":"Not logged in · Please run /login"}
```

regardless of whether the API key is supplied via env var, `--settings.apiKey`, or `--settings.apiKeyHelper`.

## Configure a file-backed helper

On an ephemeral CI runner, have the runner's secret manager mount the test
key as an owner-only file at `~/.claude/.api-key` (mode 600). Remove the
file at job end. The helper runs without the parent step's environment.

In the runner's Claude settings, set `apiKeyHelper` to the absolute path
of an executable script that reads that file. Keep the key out of the
script, settings and logs. Run plain `claude -p` and check the smoke test
below before starting the job.

## What does NOT work (don't try these)

| Pattern | Result |
|---|---|
| `claude --bare` + `ANTHROPIC_API_KEY` env var | "Not logged in" — `--bare` ignores env despite help text |
| `claude --bare` + `--settings {"apiKey":"..."}` | "Not logged in" — same |
| `claude --bare` + `--settings {"apiKeyHelper":"..."}` | "Not logged in" — same |
| `claude -p` + `--settings {"apiKey":"..."}` | "Not logged in" — `apiKey` in settings is silently ignored |
| `claude -p` + helper that expects the parent API key variable | "apiKeyHelper failed: did not return a value" — env stripped before helper invocation |

The ONLY working combo: plain `claude -p` + `apiKeyHelper` that reads from a file the workflow writes.

## Verify auth before burning budget

Always include a one-call smoke test after the apiKeyHelper write step. Disable `set -e` around the smoke since `claude -p` exits 1 on auth failure and would silently kill the step under errexit:

```bash
set +e
smoke=$(claude -p --max-turns 1 --output-format json --no-session-persistence \
  "respond with OK" 2>&1)
smoke_exit=$?
set -e

echo "claude smoke exit: $smoke_exit"
printf '%s\n' "$smoke" | head -c 400

if [ "$smoke_exit" -ne 0 ] || \
   printf '%s' "$smoke" | jq -e '.is_error == true' >/dev/null 2>&1; then
  echo "::error::Auth smoke test failed"
  exit 1
fi
```

The smoke test runs once per workflow invocation and catches auth breaks at the START of the job — not 10 PRs later when you've wasted classifier runs on every failure.

## When upstream fixes it

The fix would let `--bare` honor `ANTHROPIC_API_KEY` per the help text. When that lands, revert this rule's "do this" block to use `--bare` (saves ~60% of token cost per invocation). Anchor the revert PR on the upstream issue closure.

## Reproducer

Use a fresh home directory without cached OAuth state. With `--bare`, the
three cases above (environment, inline key and helper) returned “Not logged
in”. Repeat the smoke test with the file-backed helper and omit `--bare`
to check the working path.

## Sibling gotcha: permission mode + error capture (#1862)

Auth succeeding is not enough — the permission mode decides whether tools run:

| Mode | Headless behavior |
|---|---|
| `dontAsk` | Silently REFUSES permission-requiring tools (incl. Bash). Skills needing `gh`/`git` return empty output, no error. |
| `acceptEdits` | Uses tools without prompting — right for read-only headless skills (`/ci-debug`). |

```bash
# WRONG — empty verdicts, invisible errors, loop dies on first failure
claude -p --permission-mode dontAsk ... > verdict.json 2> err.log \
  || { cat err.log; continue; }   # errors are on STDOUT; empty-cat kills errexit loop

# RIGHT — acceptEdits + log both streams, cats guarded for bash -e
claude -p --permission-mode acceptEdits ... > verdict.json 2> err.log \
  || { cat verdict.json 2>/dev/null || true; cat err.log 2>/dev/null || true; continue; }
```
