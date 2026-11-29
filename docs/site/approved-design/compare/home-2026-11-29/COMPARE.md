# Homepage compare, 2026-11-29

Reference: `../../mockup.html` (operator approved 2026-11-29 15:14Z), rendered
unscaled as `../../mockup-{1280,390}-{dark,light}.png`.
Live: `live-{1280,390}-{dark,light}.png`, a first visit (nothing stored) to a
local `next dev --webpack` build of branch `feat/site-home-plum-gold`, headless
Chromium with `prefers-color-scheme` set, reduced motion on, cropped to the
mockup frame heights. Measured facts per capture: `live-facts.json`.

## Measured

| Capture | html class | body background | library background | h1 | page height |
|---|---|---|---|---|---|
| 1280 dark system | dark | #221b22 | oklch(0.22 0.03 330) | 59.5 px | 6,906 px |
| 1280 light system | light | oklch(0.99 0.005 70) | oklch(0.96 0.01 70) | 59.5 px | 6,906 px |
| 390 dark system | dark | #221b22 | oklch(0.22 0.03 330) | 36 px | 12,435 px |
| 390 light system | light | oklch(0.99 0.005 70) | oklch(0.96 0.01 70) | 36 px | 12,435 px |

Before (audit KB 01a22774, live site): a light system loaded `dark`; the
library stayed dark in light; the phone page was 40,835 px. No capture has
horizontal overflow.

## Differences found and fixed (round 1 to round 2)

| # | Where | Round 1 | Fix |
|---|---|---|---|
| 1 | Light hero art | Pale rectangle where the art's cream backdrop met the gold glow | Art box blends `multiply` in light and `screen` in dark, as the mockup does |
| 2 | Hero background | Kinetic grid lines much stronger than the mockup's faint dots | Grid at rest drawn at 10 % line and 22 % node alpha of the muted text token |
| 3 | Library headline | One wide line at 1280, 30 px on phones | 36 px, 26ch, weight 620; 24 px on phones, as the mockup |
| 4 | Hero headline | Balanced wrap broke "your" onto line two on phones | Natural wrap, as the mockup |
| 5 | global.css | A stray `}` from a splice broke the CSS build (tests passed) | Removed; a parity test now fails on unbalanced braces |

## Differences kept, with the reason

| # | Where | Mockup | Live | Why |
|---|---|---|---|---|
| 1 | Hero background | Static dot grid | The existing kinetic grid, now in plum and gold | Keep the existing JS art (operator rule) |
| 2 | Below the hero | Nothing | Quiet links row (cookbook, configuration, OpenAPI, MCP, SDK, CLI) | Crawlable links the agent-readiness score counts |
| 3 | First visit | No consent banner | The analytics consent banner covers part of the install row | Real first-visit state; unchanged by this work |
| 4 | Site banner, phone | One 12 px line | Two bold lines | Layout-wide fumadocs banner, outside the homepage scope |
| 5 | Install commands | `orchestkit` set in gold | Plain command text | The command renderer is shared with the docs; second change |
| 6 | Install card footer | "Then run /ork:setup" | "Then run: /ork:setup" copy chip, plus the host's docs link | Keeps the copy action and per-host docs |
| 7 | Stations row | Text chips | The existing icon-and-label station buttons | Existing component and behaviour kept |
| 8 | Phone host chips | Row cut at the edge | Row scrolls sideways, faded at the edge | Every host stays reachable |
| 9 | Phone library list | Four items | The full list in a 440 px scroll box, then "Show all 302" | Search and station filters still work on every row |
| 10 | Star count | 312 stars | "Star on GitHub" | The local build showed the no-count fallback; cause not confirmed (likely the GitHub API fetch from the sandboxed dev server). Component unchanged apart from the star colour |
| 11 | Hero art | Earlier art with a CSS tint | The same conductor redrawn in plum and gold by a gradient map, one file per theme | Operator pick: redraw, no image credits spent |
