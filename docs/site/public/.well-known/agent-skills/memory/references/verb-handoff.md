# Verbs: handoff and resume

A small session handoff. Hooks write it, one line points at it, and `resume` checks it before you trust it.

## What writes it (automatic, no model call)

`hooks/bin/handoff.mjs` runs on SessionEnd, PreCompact and Stop and writes `<git-dir>/ork-handoff.md`. The file sits in the git dir, so it never shows in `git status`, is never committed, and each worktree has its own. Outside a git repo nothing is written.

It records only names and ids: branch, head sha, dirty file names, the last 5 commit subjects, the open task titles when Claude Code persisted a task list for the session, the session id and the transcript path. Never an env value, never file content, no network, no `gh`.

- SessionEnd and PreCompact always write. Stop (end of each turn) writes only when the branch, the sha or the dirty list changed, so a killed session still leaves a file.
- Each write is atomic (temp file and rename) and carries the time the hook started. A write older than the file is skipped, so a late PreCompact never replaces a newer SessionEnd.
- A write that cannot finish its reads in about 200 ms is skipped. A hook never blocks a session.
- Opt out with `ORK_HANDOFF=0`.

## What reads it

SessionStart prints one line, and only when the file is for this branch and under 24 hours old: `Handoff from 3 h ago on feat/x: run /ork:memory resume`. Nothing else is injected and nothing is injected per prompt.

## Verb: resume

```bash
node ${CLAUDE_SKILL_DIR}/scripts/handoff.mjs resume
```

Print the output as it is. The script reads the file and re-checks every claim against live state, then marks each line:

| Mark | Meaning |
|---|---|
| LIVE | still true: the branch tip is the recorded sha, the file exists, the PR is open at that head |
| STALE | was true and has moved on (the branch tip changed, the PR head changed), or could not be checked (no `gh`) |
| GONE | what it names no longer exists: unknown sha, missing file, deleted branch, no open PR |

Trust only the LIVE lines. For each STALE or GONE line, say what changed and do not act on the old claim. The PR lookup runs `gh pr list --head <branch>` here, never in a hook.

### Conductor In flight table

When the note names a conductor `STATE.md` (a path ending in `STATE.md`) or `ORK_CONDUCT_STATE` points at one, `resume` also reads its `## In flight` table and checks each row against `origin`: the branch must exist there and sit at the recorded sha. LIVE means it does; STALE means origin moved on (or the remote could not be read); GONE means no such branch on origin. Rows still holding template placeholders are skipped. The conduct skill writes that table.

## Verb: handoff

```bash
node ${CLAUDE_SKILL_DIR}/scripts/handoff.mjs note "what the next session must know, in a sentence or two"
```

Adds a human note to the file. The note survives the automatic rewrites. Keep it to pointers (paths, PR numbers), not dumps.

## What already covers the rest

The handoff is the small piece Claude Code does not give you: where the work stood. The rest is covered:

- `claude --resume` (also `-r`, `--continue`) brings the whole conversation back. The file carries the session id and a ready `resume:` line. See the [CLI reference](https://code.claude.com/docs/en/cli-reference).
- Auto memory and `CLAUDE.md` carry facts and conventions between sessions. See [Claude Code memory](https://code.claude.com/docs/en/memory).
