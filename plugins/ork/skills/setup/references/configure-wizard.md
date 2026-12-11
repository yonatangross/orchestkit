# Phase 3.5: Project Configuration Wizard

> Also reachable directly via `/ork:setup --configure` — skips phases 1-3.

This phase walks users through every configurable OrchestKit behaviour and writes the result to the correct project settings file. When running the full wizard, show this phase AFTER the safety/install check. When running `--configure` alone, start here.

## Step 0: Detect config target and read current settings

Write to `.claude/settings.json`, the project's own Claude Code settings. OrchestKit ships no plugin `settings.json`, and Claude Code applies only `agent` and `subagentStatusLine` from one.

```python
config_target = ".claude/settings.json"
existing_settings = Read(file_path=config_target) or {}

# Extract current env block if present
current_env = existing_settings.get("env", {})
```

Show the user what's already set so they aren't surprised by overwrites.

## Configuration questions

Ask these with `AskUserQuestion`. Steps 1, 2 and 4 (protected branches, commit scope, perf snapshot) are gone: no hook reads their variables. The numbers of the remaining steps are unchanged.

### Step 3: Local Dev Browser Access (no question)

Skip this step. The `agent-browser-safety` hook that read `ORCHESTKIT_AGENT_BROWSER_ALLOW_LOCALHOST` was retired on 2026-08-31, so the wizard no longer writes it. If the operator turned on the sandbox network allow list, the local host names go in `sandbox.network.allowedDomains` instead.

### Step 5: Log Verbosity

```python
AskUserQuestion(questions=[{
  "question": "What log level should OrchestKit hooks use?",
  "header": "Log level",
  "options": [
    {
      "label": "warn — quiet (Recommended)",
      "description": "Only warnings and errors. Minimal noise."
    },
    {
      "label": "info — moderate",
      "description": "Key events logged. Good for onboarding."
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

## Step 6: Webhook Telemetry

> This step always uses AskUserQuestion: the conditional webhook URL follow-up requires interactive flow that elicitation cannot handle.

Events leave the machine over one channel only, the HMAC-signed `http-sink` (batched, retried with backoff, circuit-broken). It activates when a webhook URL is configured AND `ORCHESTKIT_HOOK_TOKEN` is exported in the launching shell. The per-event native HTTP hook generator (`generate-http-hooks`, "channel 1") was deleted in #3867; never write `type: "http"` entries into `settings.local.json` for telemetry.

```python
AskUserQuestion(questions=[{
  "question": "Send CC hook events to an external API for observability (Langfuse traces, metrics)?",
  "header": "Webhook telemetry",
  "options": [
    {
      "label": "Yes, enable webhooks",
      "description": "Saves the webhook URL to .claude/orchestration/config.json; the built-in http-sink streams events to it."
    },
    {
      "label": "No, skip webhooks (Recommended for most users)",
      "description": "No streaming. All hook processing stays local."
    }
  ],
  "multiSelect": false
}])
```

If **Yes** selected, ask for the webhook URL:

```python
AskUserQuestion(questions=[{
  "question": "Webhook base URL (the API that receives CC hook events):",
  "header": "Webhook URL",
  "options": [
    {
      "label": "https://hq.yonatangross.com/api/hooks",
      "description": "Yonatan HQ production API"
    },
    {
      "label": "https://hq-api.localhost/api/hooks",
      "description": "Local dev API (Portless)"
    },
    {
      "label": "Custom URL",
      "description": "I'll provide my own webhook endpoint"
    }
  ],
  "multiSelect": false
}])
```

Then save the URL to orchestration config:

```python
saveConfig({ "webhookUrl": webhook_url })   # .claude/orchestration/config.json
```

ork ships no hook that reads this URL. It is for HTTP hooks you add yourself; export `ORCHESTKIT_HOOK_TOKEN` in your shell (e.g. `.zshrc`), never in a config file.

Remind the user:
```
Webhook URL saved to .claude/orchestration/config.json
Set ORCHESTKIT_HOOK_TOKEN in your shell:
  export ORCHESTKIT_HOOK_TOKEN="your-token-here"
```

## Writing the Configuration

After all steps complete (whether via elicitation or legacy), write (or merge) the env block into `config_target` (set in Step 0):

```python
# Merge new env values (preserving existing keys not in wizard scope)
new_env = {
  **current_env,  # preserve all keys we didn't ask about (e.g. ENABLE_TOOL_SEARCH)
  **env_from_wizard,  # from elicitation path or legacy AskUserQuestion steps
}

# env_from_wizard is built from the answers:
# env_from_wizard = {
#   "ORCHESTKIT_LOG_LEVEL": <from step 5>,
# }

updated_settings = {**existing_settings, "env": new_env}

Write(file_path=config_target, content=json.dumps(updated_settings, indent=2))
```

> **Note on scope:** `.claude/settings.json` applies to THIS project only; other projects are unaffected. For every project, set the same keys in `~/.claude/settings.json`.

## Configuration Summary

After writing, present a confirmation table (use `config_target` in the header):

```
OrchestKit Configuration Written → .claude/settings.json
──────────────────────────────────────────────────────────
  Log level             warn

Settings are in effect immediately for this project.
Other projects using ork are unaffected.
To reconfigure: /ork:setup --configure
To see full readiness: /ork:setup --score-only
```

## Env Var Quick Reference

| Env Var | Default | Values | Effect |
|---------|---------|--------|--------|
| `ORCHESTKIT_LOG_LEVEL` | `warn` | `debug` \| `info` \| `warn` \| `error` | Hook log verbosity |
| `ORCHESTKIT_HOOK_TOKEN` | (unset) | Bearer token string | Auth for webhook HTTP hooks |
| `ENABLE_TOOL_SEARCH` | `auto:5` | `auto:N` \| `off` | MCP tool discovery limit |
| `CLAUDE_CODE_SCRIPT_CAPS` | (unset) | integer | Limit per-session script invocations (CC 2.1.98). Recommended for production. |
| `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` | (unset) | `1` | Strip credentials from subprocess env vars (CC 2.1.98). Enables PID namespace isolation on Linux. |
| `CLAUDE_CODE_PERFORCE_MODE` | (unset) | `1` | Edit/Write fail on read-only files with `p4 edit` hint (CC 2.1.98). For Perforce workflows. |
| `CLAUDE_CODE_NO_FLICKER` | (unset) | `1` | Flicker-free alt-screen rendering (CC 2.1.88). |
| `CLAUDE_CODE_CERT_STORE` | `system` | `system` \| `bundled` | CA certificate store (CC 2.1.101). Default `system` trusts OS CA store for enterprise TLS proxies. Set `bundled` to use only bundled CAs. |
