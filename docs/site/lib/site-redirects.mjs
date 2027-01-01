// The site's config redirects, in the order Next.js evaluates them: the
// first rule whose source (and `has` host condition) matches wins, and config
// redirects run BEFORE middleware. next.config.mjs serves this list;
// __tests__/legacy-host-redirect-order.test.ts replays it.
//
// Plain .mjs so next.config.mjs can import it without a TypeScript step.

import { DEVELOPER_ALIASES } from "./developer-aliases.mjs";

export const CANONICAL_ORIGIN = "https://orchestkit.dev";

// The pre-GA host. It stays on the same Vercel project and answers ONE 301 to
// the same path on CANONICAL_ORIGIN, except for the agent and MCP surface
// below, which keeps serving: installed MCP clients POST to /api/mcp, and many
// clients do not follow a 301 on POST (or replay it as a GET).
export const LEGACY_HOST = "orchestkit.yonyon.ai";
export const LEGACY_KEEP_EXACT = ["/mcp", "/mcp.json", "/ask", "/auth.md"];
export const LEGACY_KEEP_PREFIXES = ["/api/", "/.well-known/", "/agent/"];

// The production Vercel alias. Preview deployments (orchestkit-<hash>.vercel.app)
// do not match this exact host, so they stay reachable.
export const VERCEL_ALIAS_HOST = "orchestkit.vercel.app";

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hostIs = (host) => [{ type: "host", value: escapeRegex(host) }];

// Path pattern for every legacy-host path EXCEPT the kept ones (paths without
// the leading slash, exact paths anchored with $).
const LEGACY_KEPT = [
	...LEGACY_KEEP_PREFIXES.map((p) => escapeRegex(p.slice(1))),
	...LEGACY_KEEP_EXACT.map((p) => `${escapeRegex(p.slice(1))}$`),
].join("|");

// Host redirects. They come FIRST: a path redirect earlier in the list (for
// example /docs) would otherwise answer the old host with its own 307 and the
// host 301 would become a second hop.
function hostRedirects() {
	return [
		{
			source: "/",
			has: hostIs(LEGACY_HOST),
			destination: `${CANONICAL_ORIGIN}/`,
			statusCode: 301,
		},
		{
			source: `/:path((?!${LEGACY_KEPT}).+)`,
			has: hostIs(LEGACY_HOST),
			destination: `${CANONICAL_ORIGIN}/:path`,
			statusCode: 301,
		},
		{
			// (.*) and not :path*: Next matches sources strictly and trailing-slash
			// redirects are off, so :path* misses "/lab/" and that path would chain.
			source: "/:path(.*)",
			has: hostIs(VERCEL_ALIAS_HOST),
			destination: `${CANONICAL_ORIGIN}/:path`,
			statusCode: 301,
		},
	];
}

// Old-host copies of every path redirect, pointing straight at the FINAL
// URL on the canonical host. Without them the host 301 lands on a path that
// redirects again (old /docs -> 301 orchestkit.dev/docs -> 307 overview), a
// second hop. Kept paths are skipped on the legacy host: they never redirect.
function hostAliasRedirects(host, skillSlugs) {
	return pathRedirects(skillSlugs)
		.filter((rule) => host !== LEGACY_HOST || !isKeptOnLegacyHost(rule.source))
		.map((rule) => ({
			source: rule.source,
			has: hostIs(host),
			destination: `${CANONICAL_ORIGIN}${rule.destination}`,
			statusCode: 301,
		}));
}

function isKeptOnLegacyHost(path) {
	return (
		LEGACY_KEEP_EXACT.includes(path) ||
		LEGACY_KEEP_PREFIXES.some((prefix) => path.startsWith(prefix))
	);
}

// Order is the contract (first match wins): old-host copies of the path
// redirects, then the old-host catch-alls, then the path redirects that
// serve the canonical host.
/**
 * @param {string[]} [skillSlugs] the skills the build wrote as one page (lib/skill-page-slugs.mjs)
 */
export function siteRedirects(skillSlugs = []) {
	return [
		...hostAliasRedirects(LEGACY_HOST, skillSlugs),
		...hostAliasRedirects(VERCEL_ALIAS_HOST, skillSlugs),
		...hostRedirects(),
		...pathRedirects(skillSlugs),
	];
}

// Reference pages of skills that merged into or were removed from the catalog
// (the lean cuts). The old URL answers a permanent redirect to the closest page.
const RETIRED_SKILL_PAGES = [
	["remember", "memory"],
	["dream", "memory"],
	["ci-sentinel", "ci-debug"],
	// Removed, not merged (2026-12-06): nothing used it. Older lab pages still
	// print its reference URL, so it answers with the closest guide that remains.
	["documentation-patterns", "implement"],
	// Removed in the lean cut (2026-12-07): unused skills. Each lands on the
	// closest skill page that remains.
	["accessibility", "/docs/reference/agents/frontend-ui-developer"],
	["agent-orchestration", "/docs/agents/multi-agent-patterns"],
	["ai-ui-generation", "design-to-code"],
	["animation-motion-design", "/docs/reference/agents/frontend-ui-developer"],
	["async-jobs", "python-backend"],
	["audit-full", "verify"],
	["audit-activation", "doctor"],
	["bare-eval", "assess"],
	["careful", "disk-cleanup"],
	["create-plan", "implement"],
	["create-research", "brainstorm"],
	["design-import", "design-to-code"],
	["design-ship", "design-to-code"],
	["design-stylecards", "design-to-code"],
	["domain-driven-design", "/docs/reference/agents/event-driven-architect"],
	["figma-design-handoff", "design-to-code"],
	["freeze", "disk-cleanup"],
	["golden-dataset", "/docs/reference/agents/eval-runner"],
	["i18n-date-patterns", "implement"],
	["interaction-patterns", "design-to-code"],
	["iterate-plan", "implement"],
	["iterate-research", "brainstorm"],
	["json-render-catalog", "design-to-code"],
	["langgraph", "/docs/reference/agents/workflow-architect"],
	["llm-integration", "/docs/reference/agents/llm-integrator"],
	["mcp-patterns", "setup"],
	["memory-fabric", "memory"],
	["monitoring-observability", "/docs/reference/agents/monitoring-engineer"],
	["multi-surface-render", "design-to-code"],
	["multimodal-llm", "/docs/reference/agents/multimodal-specialist"],
	["okr-design", "write-prd"],
	["portless", "dev"],
	["prioritization", "write-prd"],
	["product-analytics", "write-prd"],
	["prompt-focus", "analytics"],
	["rag-retrieval", "/docs/reference/agents/data-pipeline-engineer"],
	["release-management", "/docs/reference/agents/release-engineer"],
	["responsive-patterns", "design-to-code"],
	["review-artifact-comments", "review-pr"],
	["storybook-testing", "cover"],
	["ui-components", "component-search"],
	["user-research", "write-prd"],
	["vite-advanced", "devops-deployment"],
	["zustand-patterns", "design-to-code"],
	// Removed (2026-12-08): hidden skills nothing loaded. Each lands on the closest
	// skill page that remains; older pages still link their reference URLs.
	["architecture-decision-record", "visualize-plan"],
	["architecture-patterns", "implement"],
	["design-system-tokens", "design-to-code"],
	["error-analysis", "assess"],
	["errors", "ci-debug"],
	["react-server-components-framework", "design-to-code"],
	// Removed (2026-12-09): hidden skills no agent preloaded. The files other skills
	// read at runtime moved into those skills; each URL lands on the closest page left.
	["code-review-playbook", "review-pr"],
	["database-patterns", "/docs/reference/agents/database-engineer"],
	["github-operations", "create-pr"],
	["quality-gates", "assess"],
	["scope-appropriate-architecture", "implement"],
	["testing-integration", "testing-unit"],
	["testing-llm", "/docs/reference/agents/eval-runner"],
	["testing-perf", "verify"],
	// Skill cut (2026-12-11): 9 skills merged into a kept skill (their guide lives docs-facts-ignore: dated skill cut history
	// under that skill's references/) and 7 removed. Each lands on the kept page.
	["configure", "setup"],
	["design-context-extract", "design-to-code"],
	["distributed-systems", "/docs/reference/agents/event-driven-architect"],
	["emulate-seed", "dev"],
	["mcp-visual-output", "glyph"],
	["prd-to-goal", "write-prd"],
	["swarm-migrate", "conduct"],
	["telemetry-inspect", "analytics"],
	["testing-e2e", "cover"],
	["demo-producer", "help"],
	["explore", "help"],
	["performance", "/docs/reference/agents/frontend-performance-engineer"],
	["product-frameworks", "business-case"],
	["release-sync", "memory"],
	["web-research-workflow", "browser-tools"],
	["issue-progress-tracking", "fix-issue"],
	["task-dependency-patterns", "implement"],
];

// A target above is a skill slug, or a full path when the page that covers the
// old topic is not a skill page (usually the agent that took the work over).
const retiredTarget = (to) =>
	to.startsWith("/") ? to : `/docs/reference/skills/${to}`;

// Sub-URLs of the skill reference pages the build wrote as ONE file. The docs
// generator writes a skill as a folder (index plus references, rules, ...
// pages) only while the page is over its byte budget, so a skill that shrinks
// under it drops those sub-URLs and the old links 404. The slugs come in as a
// parameter (next.config.mjs reads them with lib/skill-page-slugs.mjs): this
// file is also imported by middleware and API routes through lib/constants.ts,
// whose bundles cannot use node:fs, so it must stay free of Node APIs.
function singlePageSkillRedirects(slugs) {
	if (slugs.length === 0) return [];
	return [
		{
			// One rule for all of them: Vercel caps a project at 1024 redirects and
			// this list is copied for two old hosts. Permanent, unlike the rules
			// above: the folder is gone for good, not merged into another skill.
			source: `/docs/reference/skills/:slug(${slugs.join("|")})/:path+`,
			destination: "/docs/reference/skills/:slug",
			permanent: true,
		},
	];
}

// The site's own path redirects (canonical host).
function pathRedirects(skillSlugs = []) {
	return [
		// The ork-extras plugin was removed; the skills it still held ship in ork.
		// Slash and Markdown spellings need their own rules
		// (skipTrailingSlashRedirect is on).
		...["", "/"].map((tail) => ({
			source: `/docs/getting-started/ork-extras${tail}`,
			destination: "/docs/getting-started/installation",
			permanent: true,
		})),
		{
			source: "/docs/getting-started/ork-extras.md",
			destination: "/docs/getting-started/installation.md",
			permanent: true,
		},
		// The promote-lights mod was removed; its docs page is gone. Same three
		// spellings as ork-extras above, to the mods index.
		...["", "/"].map((tail) => ({
			source: `/docs/getting-started/claude-code/mods/promote-lights${tail}`,
			destination: "/docs/getting-started/claude-code/mods",
			permanent: true,
		})),
		{
			source: "/docs/getting-started/claude-code/mods/promote-lights.md",
			destination: "/docs/getting-started/claude-code/mods.md",
			permanent: true,
		},
		// Agents removed in the lean cut; their reference pages are gone.
		// Removed with the lean cut too: a 404 in Search Console (18 impressions).
		{
			source: "/docs/reference/agents/accessibility-specialist",
			destination: "/docs/reference/agents",
			permanent: true,
		},
		{
			source: "/docs/reference/agents/claude-design-orchestrator",
			destination: "/docs/reference/agents",
			permanent: false,
		},
		{
			source: "/docs/reference/agents/design-context-extractor",
			destination: "/docs/reference/agents",
			permanent: false,
		},
		{
			source: "/docs/reference/agents/genui-architect",
			destination: "/docs/reference/agents",
			permanent: false,
		},
		// OrchestKit 13.0.0 removed every hook, so the pages about them are gone.
		// /docs/hooks stays: it says what changed and how to write your own hook.
		...[
			...[
				"overview",
				"architecture",
				"lifecycle-hooks",
				"safety-hooks",
				"guard-scorecard",
				"memory-hooks",
				"writing-hooks",
				"spotlights/memory-validator",
				"spotlights/pattern-consistency-enforcer",
				"spotlights/stop-pipeline",
				"spotlights/unified-advisory-dispatcher",
				"spotlights/unified-dispatchers",
			].map((page) => `/docs/hooks/${page}`),
			"/docs/troubleshooting/hook-debugging",
			"/docs/reference/skills/doctor/references/hook-validation",
			"/docs/reference/hooks",
			"/docs/reference/hooks/:path+",
		].map((source) => ({
			source,
			destination: "/docs/hooks",
			permanent: true,
		})),
		// Pages that still drew impressions in Search Console and answered 404:
		// two cut agents, and a doctor reference file that was renumbered.
		...[
			["agents/ai-safety-auditor", "agents"],
			["agents/security-layer-auditor", "agents"],
			[
				"skills/doctor/references/version-compatibility/03-prompt-caching-recommendation",
				"skills/doctor/references/version-compatibility/04-prompt-caching-recommendation",
			],
		].map(([from, to]) => ({
			source: `/docs/reference/${from}`,
			destination: `/docs/reference/${to}`,
			permanent: true,
		})),
		{
			source: "/docs",
			destination: "/docs/foundations/overview",
			permanent: false,
		},
		// The Lab gallery lives at /docs/showcase/lab; /lab/ itself only serves
		// the raw public/lab/<slug>.html pages, so the bare path was a 404 for
		// anyone trimming a shared playground URL. Temporary on purpose: a cached
		// 308 would outlive a real /lab index if one is ever added.
		{
			source: "/lab",
			destination: "/docs/showcase/lab",
			permanent: false,
		},
		{
			// skipTrailingSlashRedirect is on, so the slash form needs its own rule.
			source: "/lab/",
			destination: "/docs/showcase/lab",
			permanent: false,
		},
		// Short skill URL for the spotlight (it was a 404). Temporary for the same
		// reason as /lab: a cached 308 would outlive a real page at that path.
		...["/skills/glyph", "/skills/glyph/"].map((source) => ({
			source,
			destination: "/docs/skills/spotlights/glyph",
			permanent: false,
		})),
		// The release-channels page was removed with the beta and alpha channels
		// it described (they never shipped; its `orchestkit@beta` command errored).
		// Installing is what that page's readers wanted, so the old URL lands on
		// the install page. Temporary for the same reason as /lab.
		// The demo video cookbook went with the demo-producer skill (2026-12-11 cut).
		{
			source: "/docs/cookbook/create-demo-video",
			destination: "/docs/cookbook",
			permanent: true,
		},
		{
			source: "/docs/getting-started/release-channels",
			destination: "/docs/getting-started/installation",
			permanent: false,
		},
		// Permanent: these skills are removed for good, and Search Console showed
		// the old URLs still drawing impressions on 2026-12-09 (six of the ten
		// most-shown pages in 90 days). A 307 tells Google to keep the old URL.
		...RETIRED_SKILL_PAGES.map(([from, to]) => ({
			source: `/docs/reference/skills/${from}`,
			destination: retiredTarget(to),
			permanent: true,
		})),
		// configure and performance were split into folder pages before the
		// 2026-12-11 cut, so their sub-URLs need a rule of their own (one hop).
		...[
			["configure", "setup"],
			["performance", "/docs/reference/agents/frontend-performance-engineer"],
		].map(([from, to]) => ({
			source: `/docs/reference/skills/${from}/:path+`,
			destination: retiredTarget(to),
			permanent: true,
		})),
		...singlePageSkillRedirects(skillSlugs),
		// Predictable aliases for the developer resources (orank "Developer
		// resource discoverability": use predictable URLs). Each lands on the
		// existing product-titled page; no page moves. Temporary for the same
		// reason as /lab: a cached 308 would outlive a real page at that path.
		// The list lives in lib/developer-aliases.mjs so a test can check every
		// destination is a real page and no source shadows one.
		...DEVELOPER_ALIASES.map(([source, destination]) => ({
			source,
			destination,
			permanent: false,
		})),
		{
			// A bare URL wrapped in Markdown bold (**https://.../lab/x.html**, as in
			// the #3746 PR body) keeps its asterisks when a non-GitHub autolinker
			// turns it into a link, and PostHog recorded /lab/<slug>.html** hits.
			source: "/lab/:slug([a-z0-9][a-z0-9-]*).html:stars(\\*+)",
			destination: "/lab/:slug.html",
			permanent: true,
		},
	];
}
