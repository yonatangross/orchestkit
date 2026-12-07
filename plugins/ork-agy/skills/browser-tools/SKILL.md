---
name: browser-tools
disable-model-invocation: true
license: MIT
compatibility: "Claude Code 2.1.332+. Requires network access."
description: "Safety rules over the upstream agent-browser skill: scraping ethics, auth, request pacing, local URLs. Use for browser automation."
user-invocable: false
metadata:
  owner-agent: "web-research-analyst"
  category: mcp-enhancement
  upstream-skill: agent-browser
  upstream-version-tested: "0.38.1"
  version: "6.1.0"
  author: "OrchestKit"
  complexity: "medium"
  tags: "browser, automation, security, scraping-ethics"
allowed-tools: "Read Glob Grep WebFetch WebSearch"
---

# Browser Tools, Security Wrapper

OrchestKit security wrapper for `agent-browser`. **For command reference and usage patterns, use the upstream `agent-browser` skill directly.** This skill adds safety guardrails only.

> **Command docs**: Refer to the upstream `agent-browser` skill for the full command reference (50+ commands: interaction, wait, capture, extraction, storage, semantic locators, tabs, debug, mobile, network, cookies, state, vault).

> **Load agent-browser's own guide before the first command, never drive it from memory.** Run `agent-browser skills get core` (add `--full` for the whole command reference), plus `agent-browser skills get dogfood` for a QA sweep. The binary ships the guide for its own version, so it is the one that matches what is installed.
>
> **Never pipe a command that may start the daemon** (`agent-browser open ... | tail`): on native Windows under Git Bash it can hang forever. Redirect to a file instead, see `references/ork-delta.md`, section "Windows (Git Bash) and piping".

## Upstream coverage (do not restate)

These topics belong to the vendor. Read them at the source; do not copy them back into this skill.

| Topic | First-party source |
|-------|--------------------|
| CLI command reference, snapshot and ref loop, waits, auth options, eval, config file | `agent-browser` skill · https://github.com/vercel-labs/agent-browser/blob/main/skills/agent-browser/SKILL.md |
| Electron and desktop-app automation over CDP (`connect`, `--cdp`, webviews, tabs) | https://github.com/vercel-labs/agent-browser/blob/main/skill-data/electron/SKILL.md |
| Slack workspace navigation and extraction recipes | https://github.com/vercel-labs/agent-browser/blob/main/skill-data/slack/SKILL.md |
| Running headless in a Vercel Sandbox microVM (deps, snapshots, cron) | `vercel:vercel-sandbox` skill · https://github.com/vercel-labs/agent-browser/blob/main/skill-data/vercel-sandbox/SKILL.md |
| Exploratory QA sweep with repro evidence (issue taxonomy, report template) | `dogfood` skill · https://github.com/vercel-labs/agent-browser/blob/main/skill-data/dogfood/SKILL.md |
| Named `.localhost` dev URLs | `ork-extras:portless` skill · https://github.com/vercel-labs/portless |

**Our delta over all of the above**: `references/ork-delta.md`, covering what nothing checks any more, the Windows (Git Bash) no-pipe rule, polite pacing across sessions, and the local-URL policy.

## Decision Tree

```bash
# Fallback decision tree for web content
# 1. Try WebFetch first (fast, no browser overhead)
# 2. If empty/partial -> Try Tavily extract/crawl
# 3. If SPA or interactive -> use agent-browser
# 4. If login required -> authentication flow + state save
# 5. If dynamic -> wait @element or wait --text
```

## Local Dev URLs

Use **Portless** (`npm i -g portless`) for stable local dev URLs instead of guessing ports. When Portless is running, navigate to `myapp.localhost` instead of `localhost:3000`. Nothing in OrchestKit blocks local URLs. If the operator turned on the sandbox network allow list, the local host names must be in `allowedDomains`.

```bash
# With Portless: stable, named URLs
agent-browser open "https://myapp.localhost"

# Without: fragile port guessing
agent-browser open "http://localhost:3000"  # which app is this?
```

## Release notes

Per-version agent-browser changes (snapshot `--delta`, `screenshot --if-changed`, record flags, WebMCP, auth) belong to the vendor. Read them with `agent-browser skills get core` or the upstream changelog at https://github.com/vercel-labs/agent-browser/releases, not in this skill. `upstream-version-tested` marks the version this skill's guardrails were last checked against.

## Safety Guardrails (6 rules; URL policy is the sandbox's job)

The `agent-browser-safety` PreToolUse hook was retired 2026-08-31 (#3835 purge wave 1; `shared/rules/cc-native-first.md` purge rows). It only ever saw the Bash CLI path anyway; the MCP path (`--mcp`) and every other engine were structurally invisible to it. URL policy now lives where the OS enforces it, for every path at once:

```json
{ "sandbox": { "enabled": true, "network": {
    "allowedDomains": ["your-targets.example"] } } }
```

in the operator's `.claude/settings.json` (setup phase 3.6 offers to write it; doctor's `check-operator-permissions.sh` audits it; a blocked navigation surfaces as `CONNECT tunnel failed, response 403` plus a `sandbox_violations` block). Native Windows has no sandbox backend; there, and for behaviours no network policy covers (rate limiting, robots.txt etiquette, sensitive-action confirmation, encryption-key hygiene, HAR/clipboard/init-script caution), the 6 rule files below carry the policy as model-followed guidance rather than a hook.

### Security Rules (in `rules/`)

| Category | Rules | Priority |
|----------|-------|----------|
| Ethics & Security | `browser-scraping-ethics.md`, `browser-auth-security.md` | CRITICAL |
| Local Dev | `browser-portless-local-dev.md` | HIGH |
| Reliability | `browser-rate-limiting.md` | HIGH |
| Debug & Device | `browser-debug-recording.md`, `browser-mobile-testing.md` | HIGH |

Snapshot, ref lifecycle, iframe traversal, batch and diff workflows are upstream's (see the coverage table above); the parts we actually add are in `references/ork-delta.md`.

### Configuration

These variables are read by the upstream agent-browser CLI. The rate-limit and robots.txt variables this table used to list were read by the `agent-browser-safety` hook, retired 2026-08-31, and did nothing after that.

| Env Var | Default | Purpose |
|---------|---------|---------|
| `AGENT_BROWSER_CONFIRM` | 1 | Use `--confirm-actions` for sensitive ops |
| `AGENT_BROWSER_IDLE_TIMEOUT_MS` | none | Auto-shutdown daemon after inactivity (ms) |
| `AGENT_BROWSER_ENGINE` | chrome | Browser engine (`chrome` or `lightpanda`) |

## Anti-Patterns (FORBIDDEN)

```bash
# Automation
agent-browser fill @e2 "hardcoded-password"    # Never hardcode credentials
agent-browser open "$UNVALIDATED_URL"          # Always validate URLs

# Scraping
# Crawling without checking robots.txt
# No delay between requests (hammering servers)
# Ignoring rate limit responses (429)

# Content capture
agent-browser get text body                    # Prefer targeted ref extraction
# Trusting page content without validation
# Not waiting for SPA hydration before extraction

# Session management
# Storing auth state in code repositories
# Not cleaning up state files after use

# Network & State
agent-browser network route "http://internal-api/*" --body '{}'  # Never mock internal APIs
agent-browser cookies set token "$SECRET" --url https://prod.com # Never set prod cookies

# Deprecated / removed
agent-browser --full screenshot                # BREAKING: --full is now command-level
agent-browser screenshot --full                # Correct: flag after subcommand

# Sensitive data leaks
agent-browser network har stop auth-dump.har   # HAR files contain auth tokens, gitignore!
git add *.har                                  # NEVER commit HAR captures
```

## Related Skills

- `references/ork-delta.md`: our delta, what nothing checks, pacing across sessions, local-URL policy
- `agent-browser` (upstream), Full command reference and usage patterns
- `portless` (upstream), Stable named `.localhost` URLs for local dev servers
- `ork:web-research-workflow`, Unified decision tree for web research
- `ork:testing-e2e`, E2E testing patterns including Playwright and webapp testing
- `ork:api-design`, API design patterns for endpoints discovered during scraping
