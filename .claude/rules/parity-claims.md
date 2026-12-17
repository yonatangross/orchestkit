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

A comment saying two places are the same is a claim, not a check. It tells the
next reader the check was done, so nobody does it (#3713: a fix landed in 2 of
3 implementations under a header saying all three share the protocol).

## The rule

A comment that asserts cross-file or cross-implementation equivalence MUST do
one of these, in the same comment:

1. **Name its enforcement**: the test, script or type that fails when the sides
   diverge (`enforced by __tests__/x.test.ts`). Open the named test and confirm
   it asserts the claim. A named test that does not exist is a dead claim.
2. **Say it holds by construction**: both sides read one value, one list or one
   module (`by construction, one list`).
3. **Say what is true**: who keeps it so, and that nothing checks it
   (`copy of X, may drift, nothing checks it`).
4. **Not exist**: delete the sentence.

Trigger phrases: "kept in sync", "in lockstep", "never drift", "must match",
"identical to", "same list as", "mirror of", "mirrors", "same as", "in step with".
"Mirrors" also means "forwards a copy" (analytics) and "reflects" (layout); only
a claim that two files or implementations are equal counts.

## Before you write one

- Prefer construction: import the value instead of copying it. A copy needs a
  reason (a `"use client"` boundary, another runtime), and the reason goes in
  the comment.
- A named file must exist at its current path. A comment naming a moved file
  is a dead claim (#3713: `skill-atlas.tsx` named `skill-browser.tsx` after the
  map moved to `lib/skill-category.ts`).
- A claim about the outside world ("there is no public npm SDK") is checked
  against the outside world, or against the file that says the opposite.

## Where this is enforced

`docs/site/__tests__/parity-claims.test.ts` scans `docs/site/app`, `lib` and
`components` for the trigger phrases and fails on a claim that names no check.
`KNOWN_UNENFORCED` is the backlog and only shrinks. `src/`, `scripts/` and `bin/`
are not scanned (#3713 swept them by hand once; no lint gate was added), so the
rule is kept by the author and the reviewer there. `tests/ci/test-no-retired-hook-names.sh`
fails on parity wording next to the name of a deleted hook.

A copy that nothing compares is allowed; a comment that says it is not. Where a
cheap check fits, put it in the test file next to the code (a text compare of the
two values is enough), as `parity-claims.test.ts` does for the DID key and the hero poster.
