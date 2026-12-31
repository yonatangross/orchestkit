# How a conductor setup is built

The prompt is one skill, but the setup around it has parts. This page shows each part: what it does, why it is there, and what goes wrong without it.

## The rings

Read it from the inside out. The closer to the center, the more expensive and the more careful. The further out, the cheaper and the more numerous.

```
   ┌─────────────────────────────────────────────────────┐
   │  RING 4   REVIEW LEGS  (1 or 2 per change, readers) │
   │  ┌───────────────────────────────────────────────┐  │
   │  │  RING 3   LANES  (many, short lived, cheap)   │  │
   │  │  ┌─────────────────────────────────────────┐  │  │
   │  │  │  RING 2   CONDUCTOR  (one, routes)      │  │  │
   │  │  │  ┌───────────────────────────────────┐  │  │  │
   │  │  │  │  RING 1   YOU  (goals, decisions) │  │  │  │
   │  │  │  └───────────────────────────────────┘  │  │  │
   │  │  └─────────────────────────────────────────┘  │  │
   │  └───────────────────────────────────────────────┘  │
   └─────────────────────────────────────────────────────┘
      UNDER ALL RINGS (the foundation): files, git, CI, permissions
```

The rings show cost and count, not rank. Decisions flow from the center out, results flow back in.

| Ring | Who | Model | Lives for | Writes |
|---|---|---|---|---|
| 1 | You | a person | always | goals, answers |
| 2 | Conductor | the strongest you have | hours, then hands off | briefs, state, the rolling PR |
| 3 | Lanes | the cheapest that can do the job | one job | code, tests, ROLL reports |
| 4 | Review legs | a strong model, a second one on security paths | one head | verdicts at a sha |
| foundation | files, git, CI, permissions | none | forever | the record and the locks |

**Why rings and not a crowd of equal agents?** Every agent you talk to costs you attention. With rings you talk to one, and that one talks to the rest.

## The parts, one by one

### You (ring 1)

Sets goals and budgets, answers questions only you can answer, says yes to anything that leaves the machine. Taste, money, logins and public words are yours; no prompt should decide them. Without it, agents guess at product decisions and post things you would not have posted.

### The conductor (ring 2)

Splits goals into jobs, writes a brief per job, starts lanes, reads reports, checks the claims live, keeps `STATE.md`, asks you what is yours. It opens and updates the rolling PR, and merges only when you allowed that merge. It never edits code or runs builds. Its value is the whole picture; the moment it debugs one test, its memory fills with that test and the other jobs fade. Without it, you become the conductor and your evenings go to copying text between terminals.

### Lanes (ring 3)

One job from one brief, in its own worktree, then `ROLL <branch> <sha>`. A lane asked to "also" do something drifts, so one job each. Most jobs do not need the top model; pick per job and step up only after a real failure.

### Review legs (ring 4)

A different agent, ideally a different model, reads the diff and the brief and answers LAND or HOLD at an exact sha. A model grading its own work tends to agree with itself. Security paths get two legs.

### The work folder (foundation)

Lives outside every project and is always written as a full path, so a lane inside a worktree still finds it.

```
~/conductor/.conductor/        <WORK>
├── STATE.md                   rules learned, In flight table, one line per beat
├── BRIEF-<job-id>.md          what a lane is told (the only context it gets)
└── inbox/
    ├── REPORT-<job-id>.md     what a lane says it did
    └── done/                  reports received and checked
```

Files survive a crash, a handoff and a weekend; chat does not. The session handoff is the note from `/ork:memory handoff` plus the In flight table, see `method.md` section 10.

### Worktrees (one per writing lane)

```
my-repo/                       main checkout
└── .worktrees/
    ├── j1-signup-plus/        lane j1, branch j1-signup-plus
    └── j2-readme-install/     lane j2, branch j2-readme-install
```

Two agents typing into the same folder overwrite each other and break each other's builds. Worktrees do not solve two branches that change the same lines: those conflict at fold time, so such jobs run in sequence.

### Guards (permissions and hooks)

Block what must never happen no matter what the model decides: pushing to the main branch, reading secret files, deleting outside the repo. A prompt is a request; a permission rule or a hook is a lock. Put the rules you cannot afford to have broken in the lock.

## The life of one job

```
 YOU ── goal + budget ──▶ CONDUCTOR ── BRIEF, finish line, budget ──▶ LANE
                                                                       │ PLAN
                                                                       │ work in own worktree
                                                                       ▼
 CONDUCTOR verifies ◀──────────── ROLL <branch> <sha> ───────────────┘
   │ ls-remote, checks
   ▼
 fold into the rolling PR ──▶ 1 or 2 review legs ──▶ HOLD ──▶ lane fixes ──▶ ROLL
                                                  └─▶ LAND at sha
                                                        ▼
                                  YOU (or an allowed merge) merge, readback MERGED
```

1. **Goal.** You say what you want and the budget.
2. **Brief.** The conductor writes job id, goal, finish line, budget, scope and the rule for doubt.
3. **Lane.** A fresh agent starts with only the brief, makes its own worktree, sends `PLAN` and keeps working.
4. **ROLL.** It commits, pushes and reports the branch and sha.
5. **Verify.** The conductor reads the remote itself.
6. **Fold and review.** The conductor folds the branch and opens or updates the rolling PR; one or two legs read the head, each once.
7. **Merge.** On LAND at the exact head with green required checks, the operator (or the conductor, when the operator allowed that merge) merges with the head named.
8. **Close.** The conductor reads MERGED back, closes the lane once every finished run is acted on, writes one line in `STATE.md`, tells you.

The job id rides along every step (brief name, branch, report, state line), so a late result is never orphaned.

## The three loops

```
 BEAT (every completion notice or report; a timer only as heartbeat)
   inbox ─▶ every finished run ─▶ close finished lanes ─▶ owner for stuck ones
     ▲                                                          │
     └──────────────── one line in STATE.md ◀───────────────────┘

 REVIEW (every head)
   rolling PR ─▶ legs ─▶ LAND ─▶ merge on green
                      └▶ HOLD ─▶ findings to a lane ─▶ new sha ─▶ delta review

 HANDOFF (every few hours)
   context ~2/3 ─▶ /ork:memory handoff + STATE.md ─▶ old one stops ─▶ successor runs resume
          ▲                                                                │
          └──────────── "taken over" in STATE.md ◀─────────────────────────┘
```

## What breaks, and which rule catches it

| What goes wrong | What you see | Rule that catches it |
|---|---|---|
| Two lanes edit the same file | lost changes, odd build errors | one worktree per lane; same files run in sequence |
| A lane says "done" and it is not | a "merged" PR that is still open | verify live (VERIFIED vs CLAIMED) |
| A lane guesses a product decision | behavior you never asked for | rule for doubt: BLOCKED plus a question |
| The conductor starts coding | it loses track of the other jobs | never execute |
| A job never ends | budget gone, nothing shipped | finish line and budget in every brief |
| Context fills, quality drops | it forgets rules from the morning | handoff file plus In flight table |
| A late result has no owner | a report nobody acts on | job id in brief, branch and report |
| A wrong change passes CI | a bug in main | review by a different agent, two legs on security paths |
| A verdict is read at the wrong head | unreviewed code merges | verdicts bind a 40-character sha |
| Idle lanes pile up | a list of 30 threads, none clear | the beat closes finished and idle lanes once their results are acted on |
| A quiet lane is replaced while it still runs | two lanes doing one job | replace only after the host shows it ended |
| A finished lane waits unread | a person points at work that was done an hour ago | read every lane on the host before reporting it as running; subscribe at launch, timer only as heartbeat |
| A lane is denied a permission | it routes around the lock | NEED and stop, never a workaround |
| A rule must never break | one bad turn costs real damage | put it in a permission or hook, not the prompt |

## What it costs

- The conductor uses the expensive model but mostly reads short files and writes short briefs.
- Lanes use cheaper models and run in parallel. The total is usually higher than one agent doing everything in one session; what you buy is parallelism, checked results and your own time.
- The biggest waste is a lane on the top model doing a small job, and a standing lane with nothing to do. Pick the model per job and close idle lanes once their results are acted on.
- Agent teams cost several times the tokens of one session: keep them small and close each lane once its results are acted on.
