---
tags: [named, brainstorm, fire]
max_turns: 6
timeout_seconds: 300
runs: 3
allowed_tools: [Skill]
---

Use the brainstorm skill: how could we stop losing outbound webhooks when a customer's
endpoint is down?

Facts and limits: two backend developers, one Postgres database, one Python API process
plus a cron box, about 5,000 webhooks a day. No new infrastructure may be added this
quarter. Today we POST once inside the request and log the failure.

There is no repo to look at, and I cannot answer questions or start agents, so take
those facts as final and give me the result in this message.
