---
tags: [routing-tune, review-pr, fire, train]
max_turns: 4
timeout_seconds: 180
runs: 3
allowed_tools: [Skill]
---

Can you go through the open pull request on `feat/billing-webhooks` before I click merge? It touches `src/billing/webhook.ts` (signature check, retry queue), a new migration, and two test files. I want findings by severity and a clear approve or request-changes call.
