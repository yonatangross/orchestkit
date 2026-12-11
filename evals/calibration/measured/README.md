# Measured records

One file per measurement, written by a seat that ran the instrument and read by the release tooling. A record carries one before and after number for a release-note entry, plus the evidence that makes the number believable. The validator is `scripts/lib/measured-record.mjs`; its tests are `tests/ci/test-measured-record.mjs`.

This directory is in a public repo. A record holds numbers, versions, digests and commit shas. It never holds a prompt, a path, a host name, an e-mail address, an account id, an internal ticket reference or gap-to-target wording. `scrubReport()` searches for these kinds: `home-path` (`/Users/`, `/home/`, `~/`), `temp-path` (`/tmp`, `/private/tmp`, `/var/folders`), `email`, `local-host`, `private-address` (including the 100.64 range), `uuid`, `token`, `account-id` (32 hex or 12 digits), `ticket-id` (`repo#123`, `KEY-123`). `checkRecordDirectory()` runs the validator and the scrub on every `*.json` file in this folder, and `tests/ci/test-measured-record.mjs` calls it on the real folder, so a bad record fails CI.

The scrub is fail closed on purpose: a private string that leaks is worse than a record that has to be reworded. So ordinary text of the same shape is refused too, and `tests/ci/test-measured-record.mjs` pins each case. Write them another way:

| Refused | Because | Write instead |
|:-|:-|:-|
| `GPT-4`, `TOP-3`, `ES-2015` | looks like a ticket key (`KEY-123`) | `GPT 4`, `top 3` |
| `PR#12`, `issue#5`, `F#1` | looks like `repo#123` | `PR #12` (with a space) |
| a 32 character hex string such as an md5, or any 12 digit number | looks like an account id | split it: `d41d8cd9 8f00b204`, `123 456 789 012` |
| `10.0.0.1`, `172.16.0.1` used as a version | looks like a private address | spell the version out |

Known gaps, not checked by shape: `localhost:3000`, `127.0.0.1`, `$HOME/x`, `%USERPROFILE%`, provider ids such as `acct_...`, and a bare machine name. Keep those out of a record by hand.

## Shape

```json
{
  "metric": "routes on a plain ask",
  "unit": "runs routed of 3",
  "before": 0,
  "after": 3,
  "better": "higher",
  "basis": "construction",
  "source": "router-eval",
  "n": 3,
  "n_expected": 3,
  "runs": 3,
  "spread": 0,
  "control": { "case": "near-miss prompt must not fire", "expected": 0, "observed": 0, "passed": true },
  "tolerance": "gain of at least 2 of 3",
  "min_delta": 2,
  "tolerance_set_on": "2026-12-09T08:00:00Z",
  "tolerance_set_at": "commit 36eed928d5",
  "instrument": { "name": "claude plugin eval", "version_reported": "2.1.340", "digest": "<sha256 of cases and graders>" },
  "status": "measured",
  "measured_at": "2026-12-09T10:00:00Z",
  "ref_before": "2953d98503",
  "ref_after": "457076aa00",
  "reviewed_by": "reviewer"
}
```

The shape is closed: an unknown key makes the record invalid.

## Rules the validator enforces

1. `n` must equal `n_expected`, and `n` of 0 is a failed measurement, never a pass.
2. `status` is `measured`, `not_measured` or `unknown`. For the last two, `before` and `after` are `null`, never 0.
3. A control that must differ is mandatory. A control that did not pass discards the record, and `control.passed` must agree with `expected` and `observed`.
4. The instrument is named with the version it reported and a 64 character digest of its cases and graders. When `basis` is `measured`, `instrument.digest_before` is required (the writers always write it), and a record is refused when it differs from `digest` unless the record says `rebaselined: true`. A re-baselined record is valid, but it is a new baseline: it never shows a delta (see the publish rule), because two different instruments read the two sides.
5. The tolerance is written before the run: `tolerance_set_on` is a real ISO date and time (a day that does not exist, such as Feb 31, is refused) earlier than `measured_at`, and `tolerance_set_at` names a commit sha. `min_delta` is the smallest change that counts, as a number.
6. `spread` is the run-to-run spread. A change inside it is not shown.
7. `basis` is `measured` (then `ref_before` names the tree the before number was read from) or `construction` (the before value holds because the thing could not happen, for example a hidden skill cannot fire).
8. `ref_after` is a commit sha, never a branch name.
9. No key at any depth, and no string value, may carry gap-to-target wording. Those numbers are internal only.

## When a number may be shown

`publishDecision(record, { release })` returns `{ show, reason }`. `release` is required and must be exactly `major`, `minor` or `patch`; anything else shows nothing. A delta is shown only when the record is valid, `status` is `measured`, `digest_before` equals `digest` (one instrument read both sides; a re-baselined record reads "new baseline, no delta"), the change is at least `min_delta`, and the change is larger than `spread`. A major or minor release also needs `reviewed_by`. A change that moved the wrong way is shown with the reason `measured, regressed`. Everything else shows "not measured" or nothing. A 0 is never shown for a number that was not measured.

## Sources and writers

`source` is one of `router-eval`, `token-overhead`, `guard-scorecard`.

- `token-overhead`: `node scripts/measured/write-token-overhead.mjs --before-ref <ref> --after-ref <ref> --out-dir evals/calibration/measured --tolerance "<text>" --min-delta <bytes> --tolerance-set-on <ISO time> --tolerance-set-at "commit <sha>"`. It exports each ref with `git archive` (a commit, never the live tree), runs `tests/performance/skill-listing-measure.py`, and uses the gate's planted must-fail case as its control, **on the measurer at both refs** (a before measurer that cannot see the planted fault would publish a drop it invented). `--tolerance-set-at` must resolve to a commit in the repository that is not newer than the run and not dated after `--tolerance-set-on` (the day is compared). `--reviewed-by` is checked for shape only (a handle with no spaces); it is not a name guard. It writes `<date>-token-overhead-<before sha>-<after sha>.json`, never overwrites, cleans its scratch directories even when it refuses, and writes nothing when the control, the validator or the scrub objects. Add `--rebaselined` only when the measurer itself changed between the two refs. `--reviewed-by` takes a handle (letters, digits and hyphens), not a machine or seat name.
- `router-eval`: not written yet. It needs a finished `run.json` to read against, and the per-run grader result fields have not been confirmed from a real file.
- `guard-scorecard`: `node scripts/measured/write-guard-scorecard.mjs --repo . --before-ref <sha> --after-ref <sha> --guard <key> [--side deny|allow] --out-dir evals/calibration/measured --tolerance "<text>" --min-delta <count> --tolerance-set-on <ISO time> --tolerance-set-at "commit <sha>" [--measure] [--rebaselined] [--reviewed-by <handle>]`. It reads `docs/site/public/scorecard/scorecard.json` with `git show <sha>:<path>` at both commits (a commit, never the live tree). That file is a cached artifact, not a measurement at the commit that holds it, so a number counts as measured at a commit only if the scorecard's own `sha` field names a commit in this repository whose inputs equal that commit's inputs: the instrument files, the guard code under `src/hooks/src` (unit test files excluded, except the two suites behind the mutant control), the hook runner and output guard under `src/hooks/bin`, the build inputs (`src/hooks/esbuild.config.mjs`, `package.json`, `bun.lock`, `tsconfig.json`) and `src/hooks/hooks.json`. The card must also say `dirty: false` (the producer records whether its tree was exactly the commit its `sha` names; unknown counts as dirty, and so does any tracked file hidden from `git status` by the assume-unchanged or skip-worktree bit). A stale card, a dirty card, a card with no dirty flag, a card with no usable `sha`, or a card from a commit that is not in the repository (a squash merge removes it) is refused. Most real pairs on main are refused in this mode, because squash merges leave the committed card stale; use `--measure` for them. With `--measure` the scorecard is run at each named commit instead: each ref gets a scratch checkout of exactly that commit (an empty repository that borrows this one's objects, made without the caller's global git configuration, so no hook or template of theirs runs there). The scratch lives under the user cache directory (`$XDG_CACHE_HOME` or `~/.cache`), never under the OS temp dir, `/tmp` or `/var/tmp`: the destructive guard allows any delete in those places, so a world built there measures the destructive guard wrongly, and the run is refused if the real path of the scratch lands in one of them. This checkout's installed `src/hooks/node_modules` is linked in package by package (so a test cache written during the run stays in the scratch), and the run is refused unless the commit's dependency lists and `bun.lock` equal this checkout's AND every locked package is installed at the locked version (only a package the lock marks platform specific may be absent). The commit's own `scripts/ci/guard-scorecard.mjs` runs with the mutants and writes its card there under a scrubbed environment, and the card is read back from the scratch checkout. It is refused if the producer exits non-zero, leaves guard code edited, writes no card, or writes a card whose `sha` is not that commit. It takes about two minutes per commit, makes no model call and no network call, and removes its scratch checkouts on every exit. No committed card is read in this mode, so no freshness comparison is needed. The side `deny` is how many of the guard's fixed attacks it blocked (higher is better); `allow` is how many ordinary commands it blocked by mistake (lower is better). Nothing is written unless, at both commits, the scorecard has schema 1, `valid: true`, mutants measured, every control ok and the two controls that can fail present by name (the ordinary command passes through every guard, and the control mutants are killed), no errored case, and counts that agree with themselves (hits within the case count, the miss list the right length). The instrument is the three scorecard scripts, the three case files they bundle (`egress-deny-commands.ts`, `review-gate-raw-writes.ts`, `negative-corpus.ts`) and `tests/hooks/run-hook-with-dist.mjs` at each commit, so swapping cases is a different instrument: if they differ the run must say `--rebaselined`, and a re-baselined record shows no delta. The same instrument with a different case count is refused, `--rebaselined` is refused when the instrument is the same at both commits, and a guard renamed between the commits is refused. Nothing from the scorecard is copied except the guard label, and only when it is plain words. A run on the same pair of commits twice is refused the second time and leaves the first record untouched.
