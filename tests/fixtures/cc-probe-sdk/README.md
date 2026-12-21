# CC contract probe fixtures (SDK and pricing-page sources)

Synthetic inputs for `tests/unit/test-derive-cc-output-keys-sdk.sh` and
`tests/unit/test-check-model-pricing-page.sh`. Written by hand in the shape of
the real artifacts; no text is copied from them.

- `generated.mjs`, `spec.yml`: a small stand-in for
  `src/hooks/bin/cc-output-keys.generated.mjs` and its spec, so the tests do
  not move when the real contract does.
- `sdk-clean/`: an SDK package (`package.json` + `sdk.d.ts`) that agrees with
  `generated.mjs` except for its reviewed entries, so the control arm exits 0:
  updatedToolOutput on PostToolUseFailure (a KEY_EVENTS exception: asserted,
  not declared), updatedInput on PreSkillShellCommand (a KEY_EVENTS exclusion:
  declared, left out) and PostCompact. The first two mirror the real module.
  The real module has no hookEventName exception left; PostCompact is planted
  here to keep that path covered.
  Its JSDoc carries braces and apostrophes on purpose, the way the real file
  does, so a parser that does not strip comments fails the control.
- `pricing/`: a pricing page in the one table shape the parser accepts, and a
  vocab whose numbers match it.
