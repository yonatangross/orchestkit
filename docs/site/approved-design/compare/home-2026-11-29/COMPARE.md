# Homepage compare, 2026-11-29

Reference: `../../mockup.html` (operator approved 2026-11-29 15:14Z), rendered
unscaled as `../../mockup-{1280,390}-{dark,light}.png`.
Live: `live-{1280,390}-{dark,light}.png`, a first visit (nothing stored) to a
local `next start` production build of branch `c458/site-home-fix`, headless
Chromium with `prefers-color-scheme` set, reduced motion on, cropped to the
mockup frame heights. Measured facts per capture: `live-facts.json`.

Round 1 captures used `next dev --webpack` on `c457/site-home-plum-gold`. Those
PNGs show the Next.js dev error badge ("N 1 Issue", bottom left). Production
serves (`next start`) do not show that badge and logged 4 browser console
errors per homepage load on the c458 capture pass (404 and MIME refusal for
`/_vercel/insights/script.js` and `/_vercel/speed-insights/script.js`, local
`next start` only). The dev badge was not
re-investigated on `main`; treat it as a dev-only overlay on stale captures, not
a production defect.

## Measured

| Capture | html class | body background | library background | h1 | page height |
|---|---|---|---|---|---|
| 1280 dark system | dark | #221b22 | oklch(0.22 0.03 330) | 59.52 px | 7,410 px |
| 1280 light system | light | oklch(0.99 0.005 70) | oklch(0.96 0.01 70) | 59.52 px | 7,410 px |
| 390 dark system | dark | #221b22 | oklch(0.22 0.03 330) | 36 px | 12,331 px |
| 390 light system | light | oklch(0.99 0.005 70) | oklch(0.96 0.01 70) | 36 px | 12,331 px |

Heights and colours above match `live-facts.json` from the c458 `next start` capture
(branch `c458/site-home-fix`). Older round 1 numbers (6,906 / 12,435 px) were from
`next dev` and are obsolete.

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

## Differences found and fixed (round 2 to round 3, c458)

| # | Where | Before | Fix |
|---|---|---|---|
| 6 | Library horizontal padding | 28 px both sides at all widths | 48 px from 901 px up, 16 px on phones, aligned with `--hero-pad` on the hero |
| 7 | Library headline `/ork:implement` | Tinted code chip (padding and gold wash) | Plain gold mono text, as the mockup |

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
| 10 | Star count | 312 stars | "Star on GitHub" or a live count when the GitHub API responds | Server fetch in `getStarCount()`; sandboxed or offline builds show the text fallback with no count. Not a layout defect |
| 11 | Hero art | Earlier art with a CSS tint | The same conductor redrawn in plum and gold by a gradient map, one file per theme | Operator pick: redraw, no image credits spent |
| 12 | Library catalogue filters | One station row in the mockup frame | Station row plus a second "All stations / Ask / Plan / …" filter row above the list | Existing `LibraryCatalog` filter UX; mockup showed a static crop only |
| 13 | Library catalogue header | Search field first | "All 302 / 302 of 302" counts header and a hooks note line before search | Live inventory and hook counts for agents; mockup omitted metadata |
| 14 | Library filter controls | Small pills, active pill filled gold | Tall rounded rectangles on chips and search | Shared fumadocs-adjacent control styling; restyle is follow-up |
| 15 | Library terminal panel | Text controls, divided rows, pill station tags | Window dots, bordered Pause/Replay/Skip, undivided rows, plain station text at right | Existing terminal animation component; behaviour unchanged |
| 16 | Library list rows | Three columns plus bordered station badge | Icon, then "name → description" inline, station as plain text | Existing row component from pre-mockup library |
| 17 | Phone library nav | Not in mockup | "Skip to all 302" and "Skip past the library" links | Accessibility skip links for the long phone list |