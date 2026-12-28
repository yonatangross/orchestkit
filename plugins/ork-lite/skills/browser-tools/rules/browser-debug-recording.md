---
title: Use browser debug and recording tools safely to avoid leaking sensitive data in traces
category: browser
impact: HIGH
impactDescription: "Traces, profiles, and recordings can capture auth tokens, credentials, and PII in their output files"
tags: [debug, recording, tracing, profiling, security]
---

## Browser: Debug & Recording

Use trace, profiler, and record commands for debugging and bug reports, but always review output files before sharing — they may contain sensitive data (cookies, tokens, form inputs).

**Incorrect:**
```bash
# Recording a login flow — captures credentials in video/trace
agent-browser trace start
agent-browser open https://app.example.com/login
agent-browser fill @e1 "tester@example.com"
agent-browser fill @e2 "<test password>"
agent-browser click @e3
agent-browser trace stop /tmp/trace.json
# /tmp/trace.json now contains your credentials in cleartext

# Dumping console output without filtering
agent-browser console > /tmp/console.log
# May contain auth tokens, API keys logged by the app

# Sharing errors log without review
agent-browser errors > /tmp/errors.log
git add /tmp/errors.log  # Could contain PII in stack traces
```

**Correct:**
```bash
# Record AFTER authentication (load saved state first)
agent-browser vault load my-session
agent-browser trace start
agent-browser open https://app.example.com/dashboard
# ... perform actions to reproduce bug ...
agent-browser trace stop /tmp/trace.json
# Trace captures only post-auth interactions

# Review console output before saving
agent-browser console  # Review in terminal first
# Only redirect to file after confirming no sensitive data

# Profiler for performance debugging (safe — no credentials)
agent-browser profiler start
agent-browser open https://app.example.com/slow-page
agent-browser wait --load networkidle
agent-browser profiler stop /tmp/profile.json
# Profile contains JS execution data, not credentials

# Record for visual bug reports (after auth)
agent-browser record start /tmp/bug-repro.webm
agent-browser click @e5
agent-browser wait --text "Error"
agent-browser record stop

# 30 fps by default (v0.37); raise it for a short, motion-heavy repro
# (drags, CSS transitions) and add --cursor so the pointer is visible in
# the clip. --cursor is a video-only overlay: it is hidden from
# accessibility snapshots and removed automatically on stop.
agent-browser record start /tmp/drag-bug.webm --fps 60 --cursor
agent-browser drag @e2 @e7
agent-browser record stop

# --contact-sheet (v0.38) saves a timestamped PNG of the distinct visual
# changes during the take, alongside the video, useful as a quick-glance
# summary in a bug report without asking someone to scrub the recording.
agent-browser record start /tmp/repro.webm --contact-sheet
agent-browser click @e5
agent-browser record stop
```

## HAR Network Capture (v0.21+)

HAR files capture full request/response bodies including auth tokens, cookies, and POST payloads. Treat them as sensitive.

**Incorrect:**
```bash
agent-browser network har start
agent-browser open https://app.example.com/login
agent-browser fill @e1 "tester@example.com" && agent-browser fill @e2 "<test password>"
agent-browser network har stop /tmp/full-capture.har
git add /tmp/full-capture.har  # Contains credentials in cleartext!
```

**Correct:**
```bash
# Start HAR AFTER authentication
agent-browser vault load my-session
agent-browser network har start
agent-browser open https://app.example.com/api-page
# ... perform actions to debug ...
agent-browser network har stop /tmp/api-debug.har
# Add *.har to .gitignore — never commit
```

## DevTools Inspect (v0.18+)

The `inspect` command opens a local proxy to Chrome DevTools. This is a new attack surface in shared/CI environments.

```bash
agent-browser inspect          # Opens DevTools proxy on local port
agent-browser get cdp-url      # Returns CDP WebSocket URL for external tools
```

## Clipboard Access (v0.19+)

Clipboard commands access the host clipboard without user interaction — relevant for sandboxed environments.

```bash
agent-browser clipboard read   # Reads host clipboard contents
agent-browser clipboard write "text"
agent-browser clipboard copy   # Copy current selection
agent-browser clipboard paste  # Paste clipboard contents
```

**Key rules:**
- Never trace or record login flows — credentials appear in cleartext in output files
- Load auth state via `vault load` before starting a trace/recording session
- Review `console` and `errors` output in terminal before redirecting to files
- Never commit trace, recording, profile, or HAR files to git repositories
- Use `profiler` for performance analysis — it captures execution timing, not credentials
- Store debug output files in `/tmp/` or ephemeral directories, not project directories
- Scrub trace files before sharing: remove cookies, localStorage, and network payloads
- **HAR files contain auth tokens** — add `*.har` to `.gitignore`, treat as sensitive
- **`inspect` opens DevTools** to local network — only use on trusted machines, not CI/shared envs
- **`clipboard read`** accesses host clipboard without prompt — be aware in sandboxed contexts

Additional key rules (v0.37 to v0.38):
- Recording defaults to 30 fps (v0.37). Use `--fps 60` for short, motion-heavy takes, and `--fps 10` or lower when file size matters more than smoothness on a long soak.
- `--cursor` and `--contact-sheet` (v0.38) are presentation aids for bug-report clips, not credential bearing on their own, but they still capture whatever is on screen, so the auth-timing rule above still applies.

Reference: trace, record and profiler commands are upstream, see the `agent-browser` skill. Our delta: `references/ork-delta.md` (capture output is credential bearing).
