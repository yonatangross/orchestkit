# CC version bump audit checklist

Moved out of CONTRIBUTING.md. Run this audit when you bump the minimum Claude Code version, before tagging the release. Back to [CONTRIBUTING.md](../../CONTRIBUTING.md).

**Philosophy**: "Every time there's a new model release, we delete a bunch of code." (Anthropic). OrchestKit accumulates workarounds, prompt engineering fixes, and compatibility shims that may become unnecessary as Claude Code improves. Treat each CC version bump as a code deletion opportunity.

When bumping the minimum CC version (the `>= X.Y.Z` in CLAUDE.md), run this audit **before** tagging the release:

#### 1. Review CC CHANGELOG for new capabilities

```bash
## Check what's new in the target CC version
## Compare current minCCVersion to target
grep -r 'Claude Code.*>=' CLAUDE.md
```

For each new CC capability, ask: "Does OrchestKit have a workaround for this that can now be removed?"

#### 2. Grep for version-gated code

```bash
## Find version checks, compatibility shims, and CC-specific workarounds
grep -rn 'minCCVersion\|CC 2\.1\.\|Claude Code 2\.' src/
grep -rn 'compatibility\|workaround\|shim\|polyfill\|fallback' src/skills/ src/agents/
```

Remove any code gated behind versions older than the new minimum.

#### 3. Audit prompt engineering

Review skills for prompt patterns that compensate for fixed model weaknesses:
- Overly explicit instructions that the model now handles natively
- Multi-step decomposition of tasks the model can now do in one shot
- Defensive repetition ("IMPORTANT:", "CRITICAL:", "NEVER forget to...")
- Redundant examples where the model now understands from description alone

#### 4. Simplify multi-phase skills

Check if complex multi-phase workflows can be collapsed:
- Can a 3-phase skill become 2 phases?
- Are there intermediate validation steps that the model now handles reliably?
- Can `complexity: max` skills be downgraded to `high`?

#### 5. Measure before/after

| Metric | Before | After |
|--------|--------|-------|
| Total lines in `src/skills/` | `find src/skills -name '*.md' \| xargs wc -l` | |
| Skill count | Check `manifests/ork.json` | |
| Average skill token count | `npm run test:skills` output | |

#### 6. Track deletion as a health metric

Include in the release PR description:
- Lines deleted vs. lines added (target: net negative or neutral)
- Skills simplified or removed
- Workarounds eliminated (with CC changelog reference)

A CC version bump PR that only bumps the version number without auditing for deletable code is incomplete.

### Questions?

1. Check existing issues and discussions
2. Open a new discussion for general questions
