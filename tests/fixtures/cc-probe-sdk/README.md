# CC contract probe fixtures (SDK and pricing-page sources)

Synthetic inputs for `tests/unit/test-derive-cc-output-keys-sdk.sh` and
`tests/unit/test-check-model-pricing-page.sh`. Written by hand in the shape of
the real artifacts; no text is copied from them.

- `generated.mjs`, `spec.yml`: a small stand-in for
  `src/hooks/bin/cc-output-keys.generated.mjs` and its spec, so the tests do
  not move when the real contract does.
- `sdk-clean/`: an SDK package (`package.json` + `sdk.d.ts`) that declares
  what `generated.mjs` asserts, except the pair `generated.mjs` keeps as a
  reviewed KEY_EVENTS exception (updatedToolOutput on PostToolUseFailure).
  The control arm: check mode exits 0.
  Its JSDoc carries braces and apostrophes on purpose, the way the real file
  does, so a parser that does not strip comments fails the control.
- `sdk-known-differences/`: `sdk-clean/` plus the difference still open
  between the published SDK declarations and the real generated module:
  permissionDecision, permissionDecisionReason and updatedInput on
  PreSkillShellCommand. The other three measured differences are settled in
  the module (SubagentStart additionalContext added, updatedToolOutput on
  PostToolUseFailure and PostCompact kept as reviewed exceptions), and
  `generated.mjs` mirrors that.
- `pricing/`: a pricing page in the one table shape the parser accepts, and a
  vocab whose numbers match it.
