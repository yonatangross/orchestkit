# fn-hooks-canary

Fixture-only plugin. It is never installed, never shipped, and its handlers never
run. `claude plugin validate` parses it statically in CI.

## Why it exists

OrchestKit is not migrating to Function Hooks (upstream anthropics/claude-code#91870,
tracked here as #3917). 78 of our 152 hook entries, across 28 events, have no native
address at all, and the identifiers are still moving. The decision is to keep
watching.

This fixture makes that watch mechanical instead of manual. It pins the parts of the
module contract we measured on CC 2.1.263, re-measured on 2.1.270 and re-measured on
2.1.330, so CI notices when upstream moves one:

- the `modules` key in `hooks.json` is followed and the TypeScript is parsed
- `tool.call` takes a matcher, and the matcher is echoed back
- the legacy shell-hook bridge is spelled `classic.PreToolUse`, and bare `PreToolUse`
  is rejected as "not an event" (see below)
- `session.start` is spelled that way
- `engine.create` is spelled that way and takes no matcher; it registers only in the
  middleware spread form (see below)
- `$.ui.log` is the capability name

## What moved, and when

Through 2.1.263, bare `PreToolUse` was the one bare event name the validator
accepted. From 2.1.266 it is rejected, and the binary dispatches shell PreToolUse
hooks through a `classic.PreToolUse` site. No CHANGELOG bullet between 2.1.265 and
2.1.270 mentions it (the feature is still behind `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS`),
so this canary is what noticed. The probe went red on 2026-09-09 on 2.1.266; 2.1.265
was @latest for about four hours and was never probed.

From 2.1.330, `engine.create` rejects a matcher argument: `on("engine.create", {},
fn)` fails validation as "outside its form", and the validator prescribes the
middleware spread form `on('engine.create', async ($, e, next) => { const { ...
beneath } = await next(e); return { ...beneath, ... } })`, which it echoes as
`engine.create` with no braces. The same release adds two report lines per module
(`adds to $` / `withholds from $`, both "nothing" for a pass-through) and a
`gating hook without .catch` notice for matcher-bearing hooks. `tool.call`,
`classic.PreToolUse`, `session.start` and `prompt.submit` still accept a matcher.
The probe went red three days running on 2.1.330 (2026-11-19 through 2026-11-21,
#5333); this canary is what noticed.

## What CI asserts

`scripts/validate-fn-hooks-canary.sh` runs `claude plugin validate` on this
directory and requires the reported events and capabilities to match exactly. A
rename upstream (for example the announced but not yet shipped `fs.readFile` to
`fs.read`) turns the job red, which is the signal we want.

It also wraps `negative/bare-pretooluse.ts` (deliberately not listed in
`hooks.json`) in a throwaway plugin and requires validation to FAIL with
`"PreToolUse" is not an event`. That pins the rename from the side a shape-only
validator cannot fake, so a revert upstream turns the job red too.

Because `classic.PreToolUse` validating is only a shape check, a further upstream
rename would leave the old string validating. So the script also checks that the
installed binary still defines the `event:"classic.PreToolUse"` dispatch site. It
finds the binary the same way `scripts/derive-cc-output-keys.mjs` does: the native
`versions/<x.y.z>` file, then the npm `bin/claude.exe`. The control marker
`event:"tool.call"` has to be present too; if it is missing, the result is
CANNOT OBSERVE, never a pass. Measured on 2026-09-14: one hit on each of 2.1.268,
2.1.269 and 2.1.270, and zero hits for a renamed `classic.PreToolUseV2`. Measured
again on 2.1.330 (2026-11-22): two hits for the site marker, one for the control;
the check is presence-only, so the extra dispatch site is corroboration, not drift.

On 2.1.348 the Linux x64 and Darwin arm64 binaries carry these names in a
table instead of JavaScript event literals. The canary reads the length and
index of each entry starting at `tool.call` and looks for `classic.PreToolUse`
in that same table. Examples and diagnostics also mention both names, so a
plain string match would give false positives.

## Two limits, both measured

`claude plugin validate` checks **shape, not membership**: `banana.PreToolUse` and
`$.zzz.nope` both validate clean. And it is not the runtime loader, so it cannot
observe the fold, skip semantics, or `next.to`. Do not read a pass here as proof a
noun exists.

## Version floor

The `modules` key is parsed as far back as CC 2.1.250, below our 2.1.251 support
floor, so this fixture needs no plugin floor bump. The canary script itself skips
below 2.1.266, the first release measured to carry the `classic.PreToolUse`
spelling. Measured across seven binaries for the `modules` key and three (2.1.268 to
2.1.270) for the rename; see #3917.
