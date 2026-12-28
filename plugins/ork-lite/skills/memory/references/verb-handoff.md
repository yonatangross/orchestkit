# Verbs: handoff and resume

Use `/ork:memory handoff <note>` to write a note in `<git-dir>/ork-handoff.md` for this worktree. Run `/ork:memory resume` in the next session to check it. ork-lite does not save automatically or remind you at startup.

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

Adds a human note to the file. Updating a note can retain an earlier snapshot. Recheck it with `resume`. Keep it to pointers (paths, PR numbers), not dumps.

## What already covers the rest

The handoff is the small piece Claude Code does not give you: where the work stood. The rest is covered:

- `claude --resume` (also `-r`, `--continue`) brings the whole conversation back. Use Claude Code’s own session list to find the conversation. See the [CLI reference](https://code.claude.com/docs/en/cli-reference).
- Auto memory and `CLAUDE.md` carry facts and conventions between sessions. See [Claude Code memory](https://code.claude.com/docs/en/memory).
