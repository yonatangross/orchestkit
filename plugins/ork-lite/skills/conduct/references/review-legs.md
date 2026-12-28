# Review legs

A review leg is one independent reader of one head. The conductor chooses how many legs a change gets and reads what they say; it never reviews its own briefs.

```
 change ──▶ security path? ──no──▶ 1 leg ─────────────▶ LAND | HOLD at sha
                 │
                 └─yes──▶ 2 legs, two models, two names ─▶ LAND (both) | HOLD (either)
 HOLD ──▶ lane fixes ──▶ ROLL (new sha) ──▶ delta review on the new head
```

## One leg or two

| Change | Legs |
|---|---|
| docs, tests, ordinary code | 1 |
| permissions, hooks that allow or deny, secrets handling, auth, anything that can let a risky action run unheld | 2, different models |
| anything the operator marks high risk | 2 |

The legs should look at different things. One reads the diff, CI and the repo's checks; the other runs the real code path on hostile inputs. Their value is the difference.

Each required leg runs once per sha. Before starting one, check for a review by that leg (its reviewer name or provider) on that sha: skip it if it is running or has a verdict. The other leg's review does not count. If it ended with no verdict, replace it. The replacement never overwrites the report the first one left: if that name exists in `inbox/` or `inbox/done/`, it adds `-2`, `-3` and so on.

## Trailer lines

A reviewer ends every review with three lines:

```
reviewer: <who>
reviewed-sha: <the full 40-character head sha that was read>
verdict: LAND | CLEAR | HOLD
```

- **LAND:** the change does what the brief says, the tests prove it, and it may merge at this head.
- **CLEAR:** a second, independent read (security, data, privacy) found nothing blocking at this head. Two-leg changes need LAND from one and CLEAR or LAND from the other, from two different `reviewer:` names.
- **HOLD:** do not merge. The text names each thing that must change, with a file and line.

A verdict binds the sha it names and nothing else. Check the sha against the live head (`git ls-remote`) before acting on any verdict.

## Findings

Each finding is MUST (blocks), SHOULD (fix or say why not) or NIT. A MUST names a file, a line, what is wrong and a fix. The reviewer reports what it verified and what it did not, and tags both.

## On HOLD

1. The findings go to the lane that wrote the change, as a brief, or to a new fix lane when the host shows that lane ended. Check first that they were not already sent.
2. The lane fixes at the root, runs the tests, commits, and rolls a new sha.
3. The new head gets a **delta review**: the changed files plus everything that touches them, on the new head. It does not inherit the old verdict.
4. A HOLD on a rolling PR holds the whole PR until the new head is read.

## Example

On 9 December 2026 two legs read the same rolling PR head, `91c5b42d`, and both said HOLD. One read CI and found a required check red (a missing PR playground directory) plus two unanswered review threads. The other ran the real hook runner and found a nested command that could run unheld, an ordinary lookup that was held by mistake, and a test that removed an environment variable the code under test depends on. Neither finding set contained the other. The fix produced a new head, and the new head needed a new review.
