# Routing tune round 2: the byte-capped re-fit, 2026-12-09

Round 1 (`routing-tune-2026-12-09.md`) met its routing criteria for review-pr and commit but its texts broke the repo token budget (260 bytes per model-facing description, listing total at most 6154 and down-only). Round 2 re-fits both texts to the cap, pays for any growth by trimming other descriptions, checks the free gates before any model run, and measures on a new sealed held-out set. It also tests the operator pick to make `write-prd` model-callable (removing `disable-model-invocation`).

Harness: `claude plugin eval` 2.1.340, `--ablation none`, agent claude-sonnet-5-5, 3 runs per case, deterministic graders (tool_used and a trace regex), no model judge, seat y2g. Booked USD 3.94 of the USD 5 guard.

New held-out cases 130 to 135, sealed by sha256 before any model run (`routing-tune-heldout2-seal-2026-12-09.json` for 130 to 133, `routing-tune-heldout2b-writeprd-seal-2026-12-09.json` for 134 and 135), committed in 36eed928d5 before the first run.

## Acceptance rule (same as round 1)

Held-out gain of at least 2 of 6 runs over the baseline; no new false fire on the near-miss negatives; `12-commit-should-not-fire` 3 of 3 clean; description valid and all repo gates pass.

## Free gates, run before any model spend (all passed on the candidate set)

token overhead 25 of 25 (listing 6127 of 6154), fire-cases 0 failed of 7, `test:skills`, `test:manifests`, `validate-counts` all rc 0.

## Results (routed out of the runs; baseline = origin/main descriptions)

| skill | baseline | re-fit | verdict |
|---|---|---|---|
| review-pr (256 bytes) | 0 of 6 | 0 of 6 | REJECTED: no gain on the new prompts |
| commit (249 bytes) | 5 of 6 | 6 of 6 | REJECTED: +1, under the +2 tolerance (the baseline already routes 5 of 6, so +2 was out of reach on this set) |
| write-prd (160 bytes, flag removed) | 0 of 3 (cannot fire while the flag is set, by construction) | 3 of 3 | ACCEPTED |

False fires: review-pr near-miss (126) 0 of 3, commit near-miss (128) 0 of 3, write-prd near-miss (135, "what does PRD stand for") 0 of 3, `12-commit-should-not-fire` 0 of 3.

## What shipped

Only the write-prd change, paid for by trims of disk-cleanup (-49 bytes), paired-probe (-49), glyph (-37), doctor (-28) and analytics (-25) against write-prd's +169 (name plus description). Listing 6135 of 6154. review-pr, commit, ci-debug, setup and implement keep their origin/main text (the last three were trimmed in the measured candidate only to pay for the two re-fits; they are not shipped).

## Caveats

- The shipped state is not the exact measured plugin: the measured candidate also held the re-fit review-pr and commit texts and three more trims. The write-prd result does not depend on them (the write-prd prompt and its negative never touch those skills), but this was not re-run on the shipped tree.
- The trims to disk-cleanup, paired-probe, glyph, doctor and analytics are checked only by the lexical gates (fire-cases, size). Their routing is NOT measured. Each trim removed a feature clause, not a "Use when" trigger or a "Not for" boundary.
- review-pr: the round-1 text (381 bytes) routed 6 of 6 on the round-1 held-out prompts; the 256-byte re-fit routes 0 of 6 on the round-2 prompts, and so does the origin/main text. The prompts differ, so this does not show the short text is worse than the long one; it shows the short text does not rescue these prompts. What did the lifting in round 1 (the length, the wording, or the prompts) is not separated.
- review-pr is PARKED (conductor word, 2026-12-09): it needs a trigger-phrase study, not another wording pass.
- commit: ceiling effect. Both sets together, the commit baseline is 2 of 6 (round 1) and 5 of 6 (round 2): the prompts, not the text, move the baseline most. n is small (6 runs).
- write-prd baseline is by construction (flag set means the Skill tool cannot list it), not measured. One held-out case (3 runs) is thin for an accept; the budget guard allowed one.
- Per-spawn cost: not part of this change.
