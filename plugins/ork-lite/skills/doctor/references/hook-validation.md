# Hook Validation

## What runs

`src/hooks/hooks.json` is the registry. `<install>/hooks/bin/run-hook.mjs` loads one of three bundles (`dist/pretool.mjs`, `dist/posttool.mjs`, and `dist/skill.mjs` for the review-pr skill's gate) by hook id. A dist built before `skill.mjs` existed carries the gate in `pretool.mjs`, and the runner falls back to it. `hooks/bin/handoff.mjs` runs on its own for the session handoff.

| Event | Hook | What it does |
|-------|------|--------------|
| PreToolUse (Bash, Write, Edit) | `pretool/guards` | Secret, destructive-command, fetched-code, clean-install symlink and headless deferral guards |
| Elicitation | `elicitation/elicitation-guard` | Declines MCP forms that request secrets |
| PostToolUse | `posttool/secret-handler`, `posttool/mcp-output-transform` | Masks secrets; redacts and truncates MCP results |
| SessionStart, SessionEnd, PreCompact, Stop | `handoff.mjs` | Writes and restores a short handoff |
| review-pr skill only | `skill/review-post-gate` | Keeps a review to its write paths and requested posts |

## Validation checks

```bash
# Registry parses and lists the events
jq '.hooks | keys' src/hooks/hooks.json

# Bundles exist (build them with: cd src/hooks && npm run build)
ls src/hooks/dist/*.mjs

# Run one hook by hand
echo '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}' \
  | node src/hooks/bin/run-hook.mjs pretool/guards
```

## Timing and errors

`run-hook.mjs` appends one row per run to `~/.claude/analytics/hook-timing.jsonl`.

## Troubleshooting

### Hook not firing

1. Check the matcher in `hooks.json` matches the tool name.
2. Verify the bundle exists in `dist/`.
3. Run the hook by hand as above and read its output and stderr.

### A guard blocks everything

A guard that cannot run (bundle missing or broken) blocks with exit 2. Rebuild the hooks or reinstall the plugin.
