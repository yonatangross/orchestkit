# Host support re-measurement, 2026-12-09

Re-measures the host matrix on ork 10.25.5 (the repo was far larger on 2026-11-22 and
2026-09-08). Closes gaps G2 and G10 of the ork 10 to 11 review.

**What this proves.** No model was called. Every row below proves **load**: the host's own
CLI lists the plugin or skills. **No hook was fired and no skill was run**, so no row is
"fully supported". Behavior is unmeasured everywhere in this file. Evidence (exact commands
and output) is kept in `/tmp/conductor-c458/c4ork/hosts-evidence/` on the measuring machine
and is not committed.

| Host | Version here | Measured | Load result (scope) | Behavior |
|---|---|---|---|---|
| Devin | 3000.16.16 | 2026-12-09 | `devin plugins info orchestkit`: v10.25.5, 67 skills, agents `(none)`, hooks `(none)`, rules `AGENTS.md`. Two plugins named ork are installed (`orchestkit` and `ork`), so `info ork` is ambiguous. | hooks not exercised; agents and hooks read as none by `info`, the 2026-11-22 "46 of 78" is a hooks.json event match, not a firing |
| Antigravity | 1.5.27 | 2026-12-09 | `agy plugin list`: ork 10.23.0, source antigravity, 81 skills, 4 agents, no hooks component | listed, hooks not exercised. Installed copy is 10.23.0, not 10.25.5 |
| Muse Code | 1.4.28 | 2026-12-09 | `muse plugins list`: ork 10.5.3, enabled, valid, 491 diagnostics. `muse skills list` shows 115 skills from `plugin://ork` | listed, hooks not exercised. Installed copy is 10.5.3 (stale). 491 diagnostics are unsupported frontmatter keys (`allowed-tools`, `compatibility`) ignored by Muse |
| Codex | codex-cli 0.172.0 | 2026-12-09 | `~/.codex/skills`: 3 `ork-*` skills (commit, create-pr, fix-issue); `~/.codex/agents`: 40 `ork_*.toml` role files | files present on disk only, `codex` was not asked to list them, hooks not exercised |
| Gemini CLI | 0.71.0 (latest 0.73.0, CLAIMED by operator) | 2026-12-09 | `gemini skills list`: 80 skills enabled, **0 from ork**; `gemini extensions list`: none installed; the repo ships no Gemini pack | ork not loaded here. Gemini reads `~/.agents/skills` and `~/.gemini/skills`, so the skills.sh starter would be picked up, untested |
| Cursor | 2026.11.22-e9042b2 | frozen, last measured 2026-09-08 | binary runs (`--version`); account canceled, no load check done | frozen |
| pi | n/a | frozen, last measured 2026-09-08 | `pi --version` crashes: `@earendil-works/pi-coding-agent/dist/bundle/cli.js` not found. No free load check possible | frozen |
| OpenCode | not installed | frozen, last measured 2026-11-22 | `opencode` not on PATH | frozen |

## Reading the rows

- **Scope matters.** Muse's 115 is the skills registered by `plugin://ork` in a user session,
  which also shows user (178) and built-in (25) skills; the 10.5.3 copy is old, so it does not
  tell what 10.25.5 would load. Devin's 67 matches the repo's skill dirs.
- **Agents "none" on Devin** is what `devin plugins info` prints. The 2026-11-22 audit read 36
  agents from the cached bundle and from a live session; those two disagree and neither was
  re-run with a model today.
- **Codex's README numbers (9 skills, 4 roles)** come from the pack manifest, not from this
  machine, where 3 skills and 40 role files are installed. Treat the generated table as the
  pack's contents, not as what a Codex session loaded.
- **Muse ends 2027-01-02 (CLAIMED, operator note)** and **Devin drops to Free after 15.12
  (CLAIMED)**; both were measured now because the listings need no paid call.

## Not measured (did not run)

Skill execution on any host, hook firing on any host, Gemini with ork installed, Cursor,
pi and OpenCode load. A missing number is `?`, never a pass.
