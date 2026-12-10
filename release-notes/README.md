# Release notes

One reviewed file per release, `v<version>.json`, next to `CHANGELOG.md`. The
changelog page joins each file to the release's bullets by pull request number
(`scripts/generate-changelog-data.js` writes the join into
`docs/site/lib/generated/changelog-data.ts`). A bullet with no entry shows its
title only. There is no canned text.

## Shape

```
{
  "version": "11.0.0",
  "reviewed": true,                 // false = draft, never published
  "summary": [{ "label", "text" }], // major release: exactly three lines
  "breaking": [{ "what", "do", "check", "flow"?, "links": [{ "label", "href" }] }],
  "counts": { "source", "beforeLabel", "afterLabel", "metrics": [{ "key", "label", "before", "after", "status" }] },
  "measured": null,                 // reserved for the test-diet design, leave null
  "entries": { "<PR number>": { "impact": "breaking|notice|compat|hood", "title"?, "note"?, "do"?, "viz"? } }
}
```

`notice` and `compat` entries need a `note` (what changed for the reader) and a
`do` line (`"Nothing."` when there is nothing to do). `hood` entries are titles
only. `counts` are measured from the two git tags, never copied from a PR body.

## How a release gets its notes

1. Before the release PR merges, run
   `node scripts/release-notes-draft.mjs <version> --prev v<previous> --write`.
   It seeds the file from `CHANGELOG.md`, the PR bodies and the tags, with
   `reviewed: false`.
2. A person edits every `note` and `do`, fixes the impact guesses, then sets
   `reviewed: true`, in a normal PR to `main`. The release PR itself may only
   change release-owned paths, so the notes cannot ride inside it.
3. `scripts/ci/check-release-notes.mjs` (run by `tests/ci/test-release-notes.mjs`
   and on the newest changelog version) fails a major or minor release with no
   reviewed notes. A patch may ship with titles only.
