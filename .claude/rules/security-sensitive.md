---
paths:
  - "bin/git-hooks/**"
  - ".github/workflows/**"
  - ".gitleaks.toml"
---

# Security-Sensitive File Rules

## Input Validation
- Event payloads, PR titles, branch names and file names are **untrusted**: validate before parsing or acting on them
- No `eval()`, no dynamic `require()`, no string interpolation into shell commands

## Secrets
- Never include secrets in script output or log messages
- HMAC-verify webhook payloads before processing external data
- `npm run test:security` MUST pass before committing any file matching these paths
