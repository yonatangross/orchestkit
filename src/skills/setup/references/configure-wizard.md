# Phase 3.5: Project Configuration Wizard

> Also reachable directly via `/ork:setup --configure` — skips phases 1-3.

This phase asks for the log level of the optional ork-guards hooks and writes it to the correct project settings file. When running the full wizard, show this phase AFTER the safety/install check. When running `--configure` alone, start here.

## Step 0: Detect config target and read current settings

Write to `.claude/settings.json`, the project's own Claude Code settings. OrchestKit ships no plugin `settings.json`, and Claude Code applies only `agent` and `subagentStatusLine` from one.

```python
config_target = ".claude/settings.json"
existing_settings = Read(file_path=config_target) or {}

# Extract current env block if present
current_env = existing_settings.get("env", {})
```

Show the user what's already set so they aren't surprised by overwrites.

## Configuration question: log verbosity

Ask it with `AskUserQuestion`.

```python
AskUserQuestion(questions=[{
  "question": "What log level should the ork-guards hooks use?",
  "header": "Log level",
  "options": [
    {
      "label": "info (Recommended)",
      "description": "Log routine hook events, warnings and errors. This is the default."
    },
    {
      "label": "warn (quiet)",
      "description": "Log only warnings and errors."
    },
    {
      "label": "debug — verbose",
      "description": "Full trace of every hook decision."
    }
  ],
  "multiSelect": false
}])
```

Generated env var: `ORCHESTKIT_LOG_LEVEL=<value>`

The earlier protected-branch, commit-scope and perf-snapshot questions were removed in 11.0: no hook reads those settings. Use branch protection on your git host to block direct pushes. The localhost browser question was retired too; if you turned on the sandbox network allow list, local host names go in `sandbox.network.allowedDomains`.

## Writing the Configuration

After the question, merge the env block into `config_target` (set in Step 0):

```python
# Merge new env values (preserving existing keys not in wizard scope)
new_env = {
  **current_env,  # preserve all keys we didn't ask about (e.g. ENABLE_TOOL_SEARCH)
  "ORCHESTKIT_LOG_LEVEL": <the answer>,
}

updated_settings = {**existing_settings, "env": new_env}

Write(file_path=config_target, content=json.dumps(updated_settings, indent=2))
```

> **Note on scope:** `.claude/settings.json` applies to THIS project only; other projects are unaffected. For every project, set the same keys in `~/.claude/settings.json`.

## Configuration Summary

After writing, present a confirmation table (use `config_target` in the header):

```
OrchestKit Configuration Written → .claude/settings.json
──────────────────────────────────────────────────────────
  Log level             info

Settings are in effect immediately for this project.
Other projects using ork are unaffected.
To reconfigure: /ork:setup --configure
To see full readiness: /ork:setup --score-only
```

## Env Var Quick Reference

| Env Var | Default | Values | Effect |
|---------|---------|--------|--------|
| `ORCHESTKIT_LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` | Log verbosity of the ork-guards hooks |
| `ENABLE_TOOL_SEARCH` | `auto:5` | `auto:N` \| `off` | MCP tool discovery limit |
| `CLAUDE_CODE_SCRIPT_CAPS` | (unset) | integer | Limit per-session script invocations (CC 2.1.98). Recommended for production. |
| `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` | (unset) | `1` | Strip credentials from subprocess env vars (CC 2.1.98). Enables PID namespace isolation on Linux. |
| `CLAUDE_CODE_PERFORCE_MODE` | (unset) | `1` | Edit/Write fail on read-only files with `p4 edit` hint (CC 2.1.98). For Perforce workflows. |
| `CLAUDE_CODE_NO_FLICKER` | (unset) | `1` | Flicker-free alt-screen rendering (CC 2.1.88). |
| `CLAUDE_CODE_CERT_STORE` | `system` | `system` \| `bundled` | CA certificate store (CC 2.1.101). Default `system` trusts OS CA store for enterprise TLS proxies. Set `bundled` to use only bundled CAs. |
