---
tags: [named, glyph, fire]
max_turns: 6
timeout_seconds: 300
runs: 3
allowed_tools: [Skill]
---

Use the glyph skill to show me where the disk went on the build machine.

The volume holds 500 GB and 455 GB are used. What I measured:
- docker build cache: 120 GB, safe to delete
- npm cache: 18 GB, safe to delete
- old CI logs: 42 GB, safe to delete
- postgres data: 160 GB, must stay
- home directories: 85 GB, ask the owners first
- vendor folder: the scan failed with permission denied, so no size

Answer in this message. There is no repo to look at and nothing to run.
