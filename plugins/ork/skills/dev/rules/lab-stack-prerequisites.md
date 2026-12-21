---
title: "Lab-Stack Prerequisites"
impact: "CRITICAL"
impactDescription: "Booting a half-stack (e.g. dev server without portless) leaves the user with a non-stable URL, broken auth callbacks, and an agent-browser session that points at nothing."
tags: [prerequisites, boot, all-or-nothing]
---

## Lab-Stack Prerequisites

Check prerequisites before starting services. Portless, agent-browser and jq must be on PATH. Check for emulate when the project has an emulator config.

**Incorrect:**
```bash
# Boots dev server even without portless — user gets http://localhost:3000
# instead of the stable HTTPS subdomain. Auth callbacks break in any flow
# that depends on the production-shaped URL.
pnpm dev &
agent-browser session start --name dev
```

**Correct:**
```bash
# All-or-nothing prereq sweep first
require() { command -v "$1" >/dev/null 2>&1 || { echo "✗ $1 missing"; return 1; }; }
require portless && require agent-browser && require jq || {
  echo "Skipping boot — install missing tools and re-run."
  exit 1
}
# Then proceed with full stack
```

**Key rules:**
- Check the prerequisites for the selected mode before starting services
- Exit with code 1 if a prerequisite is missing
- Show the install command for each missing prerequisite.
- Honor `CI=1` env var: skip boot entirely (CI doesn't need a dev server)
- Leave prerequisite installation to the user. For the single-project readiness check, prefer local wait-on, then PATH, then a `curl` poll if neither is installed. Never download a package during boot.

## Optional prerequisites (M127 #1561)

`tailscale` is checked **only when** `--share`, `--funnel`, or `--live` is passed.
Default `/ork:dev` invocation does not require it. Adding it to the always-required
set would create an install wall for existing users who never use sharing.

```bash
if [[ -n "${share_mode}" ]]; then
  require tailscale "brew install tailscale (or https://tailscale.com/download)" || missing=1
fi
```

Reference: `src/skills/dev/scripts/boot.sh` (prereq sweep at the top of `main()`)
