// Search Console, 2026-12: old URLs that still drew impressions. Each must
// answer a permanent redirect to a page that exists.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { siteRedirects } from "@/lib/site-redirects.mjs";

const DOCS = join(process.cwd(), "content/docs");

const exists = (path: string) => {
	const rel = path.replace(/^\/docs\/?/, "");
	return (
		existsSync(join(DOCS, `${rel}.mdx`)) ||
		existsSync(join(DOCS, rel, "index.mdx"))
	);
};

const rules = siteRedirects().filter((rule) => !("has" in rule));
const find = (source: string) => rules.find((rule) => rule.source === source);

const GONE = [
	"/docs/hooks/overview",
	"/docs/hooks/safety-hooks",
	"/docs/hooks/guard-scorecard",
	"/docs/hooks/writing-hooks",
	"/docs/troubleshooting/hook-debugging",
	"/docs/reference/hooks",
	"/docs/reference/skills/issue-progress-tracking",
	"/docs/reference/skills/task-dependency-patterns",
	"/docs/reference/skills/doctor/references/version-compatibility/03-prompt-caching-recommendation",
	"/docs/reference/agents/ai-safety-auditor",
	"/docs/reference/agents/security-layer-auditor",
];

describe("Search Console redirects", () => {
	it.each(GONE)("%s redirects permanently to a page that exists", (source) => {
		const rule = find(source);
		expect(rule, source).toMatchObject({ permanent: true });
		expect(exists(rule?.destination ?? ""), rule?.destination).toBe(true);
	});

	it("every retired skill URL lands on a page that exists", () => {
		const skillRules = rules.filter(
			(rule) =>
				/^\/docs\/reference\/skills\/[a-z0-9-]+$/.test(rule.source) &&
				!exists(rule.source),
		);
		expect(skillRules.length).toBeGreaterThan(20);
		const broken = skillRules.filter((rule) => !exists(rule.destination));
		expect(broken.map((rule) => `${rule.source} -> ${rule.destination}`)).toEqual([]);
	});

	// The sub-URL rules (`/docs/reference/skills/<name>/:path+`) share the skill
	// table's targets, which may be a skill slug or a full path. A full path that
	// gets the skill prefix again ends in a 404 two hops away.
	it("every retired skill sub-URL lands on a page that exists", () => {
		const subRules = rules.filter((rule) =>
			/^\/docs\/reference\/skills\/[a-z0-9-]+\/:path\+$/.test(rule.source),
		);
		expect(subRules.length).toBeGreaterThan(0);
		const broken = subRules.filter(
			(rule) => rule.destination.includes("//") || !exists(rule.destination),
		);
		expect(broken.map((rule) => `${rule.source} -> ${rule.destination}`)).toEqual([]);
	});
});
