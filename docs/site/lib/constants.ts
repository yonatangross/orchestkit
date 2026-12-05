// Single source of truth for all site-wide values.
// Version is read from the root manifest (manifests/ork.json).
// Counts are read from generated data (scripts/generate-docs-data.js).

import orkManifest from "../../../manifests/ork.json";
import { TOTALS, MIN_CC_VERSION } from "./generated/shared-data";

export const SITE = {
  name: "OrchestKit",
  version: orkManifest.version,
  domain: "https://orchestkit.dev",
  github: "https://github.com/yonatangross/orchestkit",
  // The GitHub account (org page) the repo lives under; a footer link gives a
  // one-hop path from any page to the org itself, not just the repo.
  githubOrg: "https://github.com/yonatangross",
  // Shell one-liner that installs the plugin when pasted into a terminal.
  // `claude install` is NOT a plugin command (it installs the Claude Code
  // native build). `orchestkit` is the marketplace name declared in
  // .claude-plugin/marketplace.json; __tests__/install-command.test.ts pins both.
  installCommand:
    "claude plugin marketplace add yonatangross/orchestkit && claude plugin install ork@orchestkit",
  // The same install as slash commands, typed inside a Claude Code session.
  installSlashCommands: [
    "/plugin marketplace add yonatangross/orchestkit",
    "/plugin install ork@orchestkit",
  ],
  // Public href is same-origin. /community is the hub. The WhatsApp invite
  // rotates behind yonyon.ai/go/orchestkit. Never a raw wa.me here.
  communityUrl: "/community",
  communityJoinUrl: "https://yonyon.ai/go/orchestkit?utm_campaign=site-community",
  ccVersion: `${MIN_CC_VERSION}+`,
} as const;

// The host the site was served from before v10 GA. It stays attached to the
// same Vercel project: middleware.ts sends pages there to SITE.domain with a
// 301, and keeps the MCP, well-known and auth.md paths at 200 so installed MCP
// clients (which often do not follow a redirect on POST) keep working.
export { LEGACY_HOST } from "./site-redirects.mjs";

// The brand mark in the nav. This is the one slot to change when a new icon
// is picked; nothing else in the nav names the image file. The SVG must hold a
// `#mark` group, and favicon.svg is a copy of it:
// scripts/gen-brand-mark.mjs makes that copy and the raster icons (the copy is
// enforced by __tests__/nav-menu.test.ts).
export const BRAND = {
  mark: "/brand/conductor-mark.svg",
} as const;

export const COUNTS = {
  // Every skill OrchestKit publishes, core ork plus the opt-in ork-extras.
  skills: TOTALS.skills,
  // What installing ork alone gives you, and what ork-extras adds (#4936).
  coreSkills: TOTALS.coreSkills,
  extrasSkills: TOTALS.extrasSkills,
  agents: TOTALS.agents,
  hooks: TOTALS.hooks,
  commands: TOTALS.commands,
} as const;

// Same ids and order as design/og-card/brand.py HOSTS (claude first). The OG
// card tagline counts len(HOSTS) - 1; SITE_TITLE uses this list so both stay
// in lockstep when a host is added or removed. Enforced by
// __tests__/site-title-host-parity.test.ts (ids and order against brand.py).
export const SITE_HOSTS = [
  "claude",
  "cursor",
  "codex",
  "muse",
  "agy",
  "devin",
  "opencode",
  "pi",
] as const;

export const SITE_TITLE = `${SITE.name}: for Claude Code and ${SITE_HOSTS.length - 1} more agents`;

// The homepage search result title (<title>, og:title, twitter:title). It
// names what the reader gets. SITE_TITLE stays the OG card tagline and the
// alt text of that card image, because the image shows that text.
// 30 to 60 characters, brand first, and it names more than one agent host:
// the plugin runs in Claude Code and the other SITE_HOSTS, so a title that
// says "Claude Code plugin" alone undersells it (SEO gaps row 1, 15.11.2026).
export const HOME_TITLE = `${SITE.name}: ${COUNTS.skills} skills for Claude Code, Cursor and Codex`;

// One-sentence summaries shared by an HTML page and its Markdown twin. Each is
// already that page's `metadata.description`; hoisting it here is what lets the
// Markdown frontmatter carry the SAME description the HTML head publishes
// instead of a second sentence that can drift away from it.
export const PAGE_SUMMARY = {
  // Root layout `metadata.description`. The homepage sets no page-level
  // override, so this is the description of "/" itself. Counts match
  // opengraph-image.tsx (COUNTS from generated shared-data).
  // Keep it 140 to 160 characters: a search result cuts a longer one.
  // Cross-harness and one skill total (AEO fix list, 15.11.2026): skills and
  // agents load in Cursor and Codex too, hooks run in Claude Code only.
  site: `${SITE.name}: ${COUNTS.skills} skills and ${COUNTS.agents} agents for Claude Code, Cursor and Codex, plus ${COUNTS.hooks} Claude Code hooks for review, testing, security, memory. Free and open source.`,
  // app/(home)/pricing `metadata.description`, and the lead of /pricing.md.
  pricing: `${SITE.name} is free and open source under the MIT license. No paid tiers, no usage limits, no account required.`,
} as const;

// Identity + entity-linking values for JSON-LD structured data.
// Only verifiable URLs are listed in `sameAs` — sameAs is the single
// highest-leverage property for AI entity disambiguation, so it must never
// point at a profile we don't control or that doesn't exist. Off-site anchors
// still to be created (Wikidata, LinkedIn, npm) are tracked as follow-ups.
export const PERSON = {
  name: "Yonatan Gross",
  url: "https://github.com/yonatangross",
} as const;

export const ORG = {
  legalName: "OrchestKit",
  // The canonical support channel — there is no hosted contact desk; issues are
  // triaged on GitHub. Used for schema.org contactPoint (contactType + url).
  supportUrl: `${SITE.github}/issues`,
  // ISO 3166-1 alpha-2 — the maintainer's country (honest, country-level only).
  country: "IL",
} as const;

// Yonyon — the independent software studio that publishes OrchestKit. The apex
// brand "Yonyon" (from the former domain orchestkit.yonyon.ai) collides with an
// unrelated musician in search/training corpora. Modeling Yonyon as a
// first-class Organization (parent of OrchestKit) with its own /yonyon page and
// a disambiguatingDescription gives a "yonyon"-keyed crawler or LLM a canonical
// resolution target that points back at this product — honestly, without
// claiming any identity we don't hold.
export const YONYON = {
  name: "Yonyon",
  description:
    "Yonyon is an independent software studio building developer tooling for AI-assisted engineering. It is the publisher of OrchestKit, a free, open-source library of skills and agents for Claude Code, Cursor, Codex and other agent hosts.",
  // Plain-language collision note, surfaced as schema.org disambiguatingDescription.
  disambiguation:
    "Yonyon here is a software studio (the publisher of OrchestKit), not the musician of the same name.",
  // Apex brand home. The studio's official website is the apex domain, and the
  // /yonyon page there is the canonical brand page for the studio entity. The
  // Yonyon Organization JSON-LD reuses the apex entity (url + sameAs point at
  // the apex; see structured-data.tsx) so the docs subdomain never declares a
  // second, competing studio Organization (#4144).
  apex: "https://yonyon.ai",
  apexPage: "https://yonyon.ai/yonyon",
  // This site's own /yonyon page: the docs-subdomain twin of the brand page.
  // Page url (breadcrumb, mainEntityOfPage) or sameAs only, never the
  // Organization's official website.
  url: `${SITE.domain}/yonyon`,
  wikidata: "https://www.wikidata.org/wiki/Q141457913",
  // The logo the apex site declares for this same entity (@id
  // https://yonyon.ai/#organization), restated verbatim so the two
  // declarations agree. Read from yonyon.ai's own JSON-LD on 15.11.2026.
  logo: { url: "https://yonyon.ai/logo.png", width: 512, height: 512 },
} as const;

// Authoritative external references for the OrchestKit entity. Reused verbatim
// in every Organization JSON-LD block so the entity graph never sees conflicting
// identifiers (a documented anti-pattern).
export const SAME_AS = [
  SITE.github, // GitHub repository
  PERSON.url, // Maintainer GitHub profile
  "https://www.wikidata.org/wiki/Q140128295", // Wikidata: OrchestKit
  "https://www.wikidata.org/wiki/Q141457913", // Wikidata: Yonyon studio
  // Official MCP Registry entry (published via mcp-publisher; queryable by name).
  // Provides bi-directional verification between the docs site and the registry.
  "https://registry.modelcontextprotocol.io/v0/servers?search=orchestkit",
  // mcp.so listing. Bi-directional verification for the docs ⇄ mcp.so registry.
  "https://mcp.so/server/orchestkit/yonaigross",
  // skills.sh directory listing (self-published from this repo; installable via
  // `npx skills add yonatangross/orchestkit`). Bi-directional verification for
  // the docs ⇄ skills.sh directory.
  "https://www.skills.sh/yonatangross/orchestkit",
  // Package registry pages for the packages /llms.txt advertises: the npm CLI
  // and the two PyPI packages (the second is the published hook-contract SDK).
  // npm also publishes @orchestkit/hook-contract (0.1.2, checked 2026-12-04),
  // which llms.txt does not advertise yet, so it is not listed here. Enforced
  // by __tests__/parity-claims.test.ts: every package llms.txt links must
  // appear in this list.
  "https://www.npmjs.com/package/orchestkit",
  "https://pypi.org/project/orchestkit/",
  "https://pypi.org/project/orchestkit-hook-contract/",
] as const;

export const BANNER_TEXT = `OrchestKit v${SITE.version} · ${COUNTS.skills} skills (${COUNTS.extrasSkills} opt-in), ${COUNTS.agents} agents, ${COUNTS.hooks} hooks · works in ${SITE_HOSTS.length} agents`;

// Providers OrchestKit or this docs site genuinely integrates with — each entry
// below is backed by a real dependency or documented integration, not a
// wishlist. Used for the `mentions` property on JSON-LD (schema.org: entities
// referenced but not asserted as the same entity — unlike `sameAs`, which this
// site reserves for verified profiles of OrchestKit itself) and for the
// "Integrations" section of /llms.txt and /api/md.
//   - Anthropic: publisher of Claude Code, the agentic CLI this plugin extends.
//   - Tavily: documented MCP server integration (web search/extract/crawl/deep
//     research) — see content/docs/foundations/mcp-servers.mdx.
//   - PostHog: product analytics for this docs site itself (posthog-js,
//     same-origin proxied via /ingest — see instrumentation-client.ts).
//   - Vercel: hosting platform for this docs site (see vercel.json and the
//     orchestkit.vercel.app canonical-domain redirect in next.config.mjs).
export const INTEGRATIONS = [
  {
    name: "Anthropic",
    url: "https://www.anthropic.com",
    description:
      "Publisher of Claude Code, the agentic CLI that OrchestKit extends as a plugin.",
  },
  {
    name: "Tavily",
    url: "https://tavily.com",
    description:
      "Documented MCP server integration for web search, extraction, crawling, and deep research.",
  },
  {
    name: "PostHog",
    url: "https://posthog.com",
    description:
      "Product analytics for this docs site, proxied same-origin and anonymous (no login exists on this site).",
  },
  {
    name: "Vercel",
    url: "https://vercel.com",
    description: "Hosting platform this docs site is deployed on.",
  },
] as const;
