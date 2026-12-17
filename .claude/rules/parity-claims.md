---
paths:
  - "src/**/*.ts"
  - "src/skills/*/scripts/**"
  - "scripts/**"
  - "bin/**"
  - "docs/site/app/**"
  - "docs/site/lib/**"
  - "docs/site/components/**"
  - "docs/site/__tests__/**"
---

# Comments that claim parity must name their enforcement

A comment saying two places are the same is a claim, not a check: the next reader
trusts it and looks no further (#3713: a fix landed in 2 of 3 implementations).

## The rule

A comment that asserts two files or implementations are equal MUST do one of
these, in the same comment:

1. **Name its enforcement**: the test, script or type that fails when the sides
   diverge (`enforced by __tests__/x.test.ts`). Open it and confirm it asserts
   the claim. A named file that is missing or has moved is a dead claim.
2. **Say it holds by construction**: both sides read one value, list or module.
3. **Say what is true**: who keeps it so, and that nothing checks it
   (`copy of X, may drift, nothing checks it`).
4. **Not exist**: delete the sentence.

Trigger phrases: "kept in sync", "in lockstep", "never drift", "must match",
"identical to", "same list as", "mirror of", "mirrors", "same as", "in step with".
"Mirrors" meaning "forwards a copy" (analytics) or "reflects" (layout) is no claim.

Prefer construction: import the value. A copy needs a reason (a `"use client"`
boundary, another runtime), and the comment gives it. Check a claim about the
outside world ("there is no public npm SDK") against the outside world, or against
the file that says the opposite.

## Where this is enforced

`docs/site/__tests__/parity-claims.test.ts` scans `docs/site/app`, `lib` and
`components` for most of these phrases (not "mirrors", "same as", "in step with")
and fails on a claim that does none of 1 to 3. Its `KNOWN_UNENFORCED` backlog only
shrinks. `src/`, `scripts/` and `bin/` are not scanned: author and reviewer keep
the rule there. `tests/ci/test-no-retired-hook-names.sh` fails on parity wording
next to one of the retired hook names it lists, in shipped hook source. Where a
cheap check fits, a text compare of the two values in a nearby test is enough.
