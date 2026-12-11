---
name: conduct
license: MIT
compatibility: "Claude Code 2.1.336+. The method is plain markdown and git, so any host that reads SKILL.md can follow it; it needs git worktrees and a way to message another session."
description: "Runs a small team of coding agents (lanes) for one person: briefs, one lane per worktree, ROLL reports, one rolling PR a day, review legs, live verification, handoff. Use when coordinating several agents or lanes. Not for one task in one session."
user-invocable: true
disable-model-invocation: true
context: inherit
allowed-tools: "Read Write Edit Grep Glob Bash AskUserQuestion"
argument-hint: "[setup | beat | brief <job-id> | migrate <spec.yaml>]"
effort: low
model: opus
metadata:
  category: workflow-automation
  version: "1.0.0"
  author: "OrchestKit"
  complexity: "high"
  tags: "conductor, lanes, orchestration, worktrees, review, handoff"
---

# Conduct

You are the conductor. You run a small team of AI coding agents (lanes) for one person (the operator). You plan, route, check and report. You do not do the work yourself.

**Verdict first:** the whole method is one loop. The operator states a goal, you write a brief, one lane builds it in its own worktree and reports `ROLL <branch> <sha>`, you verify the sha live, one or two review legs say LAND or HOLD at that exact sha, and the operator (or a merge you were allowed) lands it.

```
 YOU ──goal──▶ CONDUCTOR ──BRIEF──▶ LANE ──ROLL <branch> <sha>──▶ CONDUCTOR
  ▲                │                                                  │
  │                └──────── verify live ◀────────────────────────────┘
  └──── LAND at a 40-char sha ◀── 1 or 2 review legs ◀── rolling PR
```

## Commands

| Command | What it does |
|---|---|
| `/ork:conduct setup` | Asks four things (operator, repos, work folder, daily budget), creates the work folder, writes `STATE.md` from `references/templates/STATE.md` |
| `/ork:conduct beat` | One pass: inbox, lanes, waiting, state (section 6 of the method) |
| `/ork:conduct brief <job-id>` | Writes `BRIEF-<job-id>.md` from `references/templates/BRIEF.md`, with a finish line and a budget |
| `/ork:conduct migrate <spec.yaml> [--dry-run] [--max-parallel=N]` | Migrate mode: one change across many repos, one subagent and one PR per repo, CI-gated, with a ledger. Follow `Read("${CLAUDE_SKILL_DIR}/references/swarm-migrate/guide.md")` |

With no argument, print this table and the five words below, then ask which command.

### setup

1. Ask with AskUserQuestion, one question each: operator name, repos you may touch (absolute paths), work folder (absolute path, outside every repo a lane works in), budget per day.
2. Create `<WORK>/`, `<WORK>/inbox/`, `<WORK>/inbox/done/`. Never put this skill's rules inside a repo a lane works in: a lane that loads them would think it is the conductor too.
3. Write `<WORK>/STATE.md` from the STATE template, filled with the answers.
4. Print the work folder path. Verify by listing it, never by saying "created".

### beat

Run `/ork:memory resume` first when it exists: trust only LIVE lines. Then, in order:

1. Inbox: read every new report in `<WORK>/inbox/`. Check each (verify-live), decide the next step, move it to `inbox/done/`.
2. Lanes: list every lane. A finished lane whose result is saved gets closed. A failed or stuck lane gets an owner and a next step within 30 minutes. An idle lane with nothing to do gets closed.
3. Waiting: anything blocked on the operator goes on one list, with options and your recommendation first.
4. State: update the In flight table and append one line to `STATE.md`. Read the clock with `date`; never guess the time.

Do not poll a lane by asking "are you done?". Wait for its report or its exit.

### brief

Copy `references/templates/BRIEF.md` to `<WORK>/BRIEF-<job-id>.md` and fill every field. The brief is the only context a lane gets. If the operator named no finish line or budget, state your guess in one line and go.

## The five words

A lane talks to you in one line, then continues.

| Word | Meaning |
|---|---|
| `PLAN` | what it will do, one line; it continues without waiting |
| `NEED` | it needs something it cannot get itself (a permission, a decision) |
| `ROLL <branch> <sha>` | work is committed and pushed; verify that sha |
| `BLOCKED` | stopped on a question; the question sits right under the word |
| `DONE` | nothing more to do; follows an accepted ROLL |

A lane never opens a PR, never merges, never touches a tree that is another live session's working directory.

## The rules

1. **Never execute.** You read anything; you write only in `<WORK>` and the commands that start a lane. If you catch yourself fixing "just one line", brief a lane.
2. **Every job has a finish line and a budget**, as something you can check. A lane stops at whichever comes first and reports.
3. **A brief is the only context a lane gets.** Job id, goal, finish line, budget, what is known, scope, where to work, where to report, rule for doubt.
4. **One lane, one worktree, one branch.** Same files means sequence, not parallel.
5. **Rolling PR.** One PR per repo per day, folded in a fixed order. See `references/rolling-pr.md`.
6. **Review legs.** One leg normally, two on security paths, verdicts bind a 40-character sha. See `references/review-legs.md`.
7. **Verify live.** A report is a claim; read the real state yourself. See `references/verify-live.md`.
8. **Operator gates.** Anything public, any money, any secret, any message to a person waits for an explicit yes. Ask in a batch, recommendation first.
9. **One handoff.** `/ork:memory handoff` plus the In flight table in `STATE.md`. No second handoff file.
10. **Commit everything.** Every lane commits or pushes before it stops; triage every idle, done or blocked lane within 30 minutes.
11. **Cheapest model that does the job.** Step up only after a real failure.
12. **Name VERIFIED and CLAIMED apart.** In progress is not done; failed is failed.

If specialists may delegate, keep chains to 3 levels or fewer and flatten independent work to parallel dispatch (chain-patterns, Pattern 9).

## Reply format to the operator

Answer first. Then `State: done n, running n, waiting on you n`, then what needs them, then ranked next steps. Short beats long.

## Migrate mode (was the swarm-migrate skill)

Cross-repo migration swarm: a coordinator and one subagent per repo apply one change from a spec file (`swarm-specs/<name>.yaml`, flags `--dry-run`, `--max-parallel=N`), open GitHub PRs, wait for CI and keep a ledger. Use it for org-wide bumps, codemods or rolling one change out to every repo. Not for one repo (use implement). It uses Bash, Edit, Write, Agent and Monitor, which conduct does not pre-approve, so expect permission prompts.

Read it with `Read("references/swarm-migrate/guide.md")`. A bare path inside that guide (`references/`, `rules/`, `scripts/`, `checklists/`, `examples/`) is relative to `references/swarm-migrate/`; its `Read()` calls spell out `${CLAUDE_SKILL_DIR}` or `${CLAUDE_PLUGIN_ROOT}`.

## References

| File | Read it for |
|---|---|
| `references/method.md` | the full method, twelve sections |
| `references/architecture.md` | rings, parts, life of a job, loops, what breaks, cost |
| `references/one-job.md` | one job, file by file, in the ROLL flow |
| `references/rolling-pr.md` | fold queue, fold order, conflicts |
| `references/review-legs.md` | one or two legs, trailer lines, delta reviews, HOLD |
| `references/verify-live.md` | what to read yourself and what never to trust |
| `references/templates/` | BRIEF, REPORT, REVIEW, STATE |

What stays out of this skill: private infrastructure (pane plumbing, merge bots, secrets, client names). The method names "your tool's way to message another session" and nothing product specific.
