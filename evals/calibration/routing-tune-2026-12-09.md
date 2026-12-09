# Routing tune: review-pr, auto, commit, brainstorm, 2026-12-09

Question: can the descriptions of the four skills that missed in the 2026-12-09 pilot (review-pr, auto, commit, brainstorm) be tuned so the Skill tool fires for realistic prompts, without new false fires?

Harness: `claude plugin eval` 2.1.340, `--ablation none`, agent claude-sonnet-5-5, 3 runs per case, deterministic graders only (tool_used and regex on the trace, so no model judge), seat y2g (subscription, no API key). Base plugin: `plugins/ork` at origin/main 2953d98503 (ork 11.0.0). Booked cost USD 14.02 of the USD 15 quota guard.

Cases: `evals/110` to `evals/128` (19 cases: per skill 2 train prompts and 2 held-out prompts, plus 3 near-miss negatives) and the existing `12-commit-should-not-fire`. The held-out prompts are sealed by hash in `routing-tune-heldout-seal-2026-12-09.json` (sha256 c28cdc89499c928e...); their transcripts were never read, only pass counts.

## Acceptance rule (written before the first run)

A new description is accepted only if all hold: (a) held-out fires rise by at least 2 of 6 runs over the baseline; (b) no negative shows a new false fire of that skill; (c) `12-commit-should-not-fire` stays 3 of 3 clean; (d) the description is valid (under 1024 characters, no angle brackets, says what and when with user phrases) and the repo gates pass.

## Results (routed out of 6 runs; baseline = current descriptions)

| skill | train before | train after | held-out before | held-out after | verdict |
|---|---|---|---|---|---|
| review-pr | 0 | 4 (revised text) | 0 | 6 (revised text) | routing criteria met; NOT SHIPPED, over the repo token budget |
| commit | 5 | 6 | 2 | 6 | routing criteria met; NOT SHIPPED, over the repo token budget |
| auto | 0 | 3 | 0 | 0 | REJECTED (the train gain did not generalise) |
| brainstorm | 3 | 3 | 0 | 1 | REJECTED (+1, under the +2 tolerance) |

False fires: 0 of 3 on each of the four negatives in every pass, including `12-commit-should-not-fire`.

## What happened to review-pr

The first candidate (506 characters) scored 5 of 6 on train and 6 of 6 on held-out, but it failed the repo's own gate `tests/skills/triggering/test-fire-cases.mjs`: the prompt "write the PR title and body" (case 60) now ranked review-pr above create-pr (17.3 against 11.7). The gate passes on clean main, so criterion (d) rejected that text. A tighter text (381 characters, no `gh`, `git`, `branch` repetition) was chosen on the free lexical gate before any model result, then re-measured: train 4 of 6, held-out 6 of 6, negatives clean. **The review-pr held-out prompts were therefore looked at twice** (the first text and the revised one); the other three skills once.

## Caveats

- n is small: 6 runs per skill per split. A +1 difference is noise at this size; the accepted gains (+6 and +4) are not.
- The accepted descriptions grow the always-on listing by about 300 characters (roughly 75 tokens).
- Why review-pr missed: in a probe the model reached for Bash first (disabled in this harness), then answered "I cannot review this PR yet", never trying the Skill tool. The wording that fixed it says the skill reads the diff itself and needs no checkout.
- 28 of the 58 skills have `disable-model-invocation: true` and can never be routed by the Skill tool; the four tuned skills are not among them.
- auto and brainstorm stay as they are. A different approach for them (not another wording pass on a held-out set already seen) is the next step if they matter.

## Why nothing shipped: the repo token budget (found at the pre-upload gate)

`tests/performance/test-token-overhead.sh` (run by `bin/git-hooks/pre-push`) rejected both measured texts:
- per-skill cap: a model-facing core skill's description plus when_to_use may be at most 260 bytes; commit measured 447 and review-pr 381;
- down-only ratchet: the listing total is 6545 bytes against a ceiling of 6154 that only moves down.

My acceptance criterion (d) named the 1024 character limit and the fire-case gate but not this gate, so the first two checks passed and this one was only found at upload. Total session overhead is fine (4916 tokens of 7900); the two limits above are what fail.

The measured texts, for the next attempt (kept on the local branch `routing-descriptions-measured` at 9bd587fae5, not uploaded because pre-push would reject them):

- review-pr (381 bytes): "Vets a PR or a release range: reads the diff itself, runs parallel reviewers (quality, security, tests, architecture, performance) and gives ranked findings with an approve or request-changes verdict. Use when asked to review, vet, go through or sign off on a PR number or link before shipping; no checkout needed. Not for design scores (use assess) or running suites (use verify)."
- commit (447 bytes): "Creates the git commit: reads the staged diff, picks a Conventional Commits type and scope, writes the message, blocks secrets and generated-only files, and runs the commit hooks. Use when asked to commit, make or create the commit, save my progress, write the commit message for staged changes, or commit what is staged, even when you cannot run git yourself and only need the exact message. Not for explaining commit conventions or git concepts."

To ship, either the cap and ceiling change (a policy call: +391 bytes, about 98 tokens), or each text is re-fitted to at most 260 bytes with the total at or under 6154 and re-measured at 3 runs on the held-out prompts (about USD 3; this task's quota guard is spent, 14.02 of 15). A re-fitted text is a new candidate, and the held-out set has been used for it before.
