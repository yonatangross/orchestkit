import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SITE } from "@/lib/constants";
import { PLUGIN_BLURBS, SOURCES, readMarketplace } from "@/lib/marketplace";
import {
	ALPHA_ANCHOR,
	DESCRIPTION,
	MARKETPLACE,
	MARKETPLACE_ANSWER,
	MARKETPLACE_FAQS,
	MODS,
	MODS_PAGE,
	MODS_VERSION_RULE,
	SEO_TITLE,
	STABLE_TAG,
} from "@/lib/marketplace-page-copy";

const words = (t: string) => t.trim().split(/\s+/).length;
const DASH = /[—–]|--/;
const pageSrc = readFileSync(
	join(process.cwd(), "app", "(home)", "claude-code-plugins-marketplace", "page.tsx"),
	"utf8",
);

describe("/claude-code-plugins-marketplace data", () => {
	it("reads the repository marketplace and names this site's install flow", () => {
		expect(MARKETPLACE.name).toBe("orchestkit");
		expect(SITE.installCommand).toContain("plugin install ork");
		expect(SITE.installCommand).toContain("yonatangross/orchestkit");
		const names = readMarketplace().plugins.map((p) => p.name);
		expect(names).toContain("ork");
		expect(names).toContain("ork-alpha");
	});

	it("has a plain line for every listed entry and none for a missing one", () => {
		const listed = MARKETPLACE.plugins.map((p) => p.name);
		expect(new Set(listed).size, "a name is listed twice").toBe(listed.length);
		// The 13.0.0 pin adds ork-guards and removes ork-lite. No other name may differ, either way.
		const names = new Set([...listed, "ork-guards", "ork-lite"]);
		expect(Object.keys(PLUGIN_BLURBS).sort()).toEqual([...names].sort());
	});

	it("reads the stable pin as a release tag and counts the mods", () => {
		expect(STABLE_TAG).toMatch(/^v\d+\.\d+\.\d+$/);
		expect(MODS.length).toBeGreaterThanOrEqual(1);
		expect(MODS.every((m) => m.ref === "main" || m.ref.length > 0)).toBe(true);
	});
});

describe("/claude-code-plugins-marketplace copy", () => {
	it("answers first in 25 to 60 words, with no hedge", () => {
		const n = words(MARKETPLACE_ANSWER);
		expect(n).toBeGreaterThanOrEqual(25);
		expect(n).toBeLessThanOrEqual(60);
		expect(MARKETPLACE_ANSWER).not.toMatch(/it depends/i);
		expect(MARKETPLACE_ANSWER).toContain(`ork@${MARKETPLACE.name}`);
		for (const entry of MARKETPLACE.plugins.filter((p) => p.kind === "plugin")) {
			expect(DESCRIPTION).toContain(entry.name);
			expect(MARKETPLACE_ANSWER).toContain(entry.name);
		}
	});

	it("keeps the title, description and copy in range and dash free", () => {
		expect(`${SEO_TITLE} | ${SITE.name}`.length).toBeGreaterThanOrEqual(30);
		expect(`${SEO_TITLE} | ${SITE.name}`.length).toBeLessThanOrEqual(60);
		expect(DESCRIPTION.length).toBeGreaterThanOrEqual(140);
		expect(DESCRIPTION.length).toBeLessThanOrEqual(160);
		expect(/[0-9]/.test(DESCRIPTION)).toBe(true);
		const all = [
			MARKETPLACE_ANSWER,
			DESCRIPTION,
			SEO_TITLE,
			...MARKETPLACE_FAQS.flatMap((f) => [f.question, f.answer]),
		].join(" ");
		expect(DASH.test(all)).toBe(false);
	});

	it("states the mods version rule the operator approved", () => {
		expect(MODS_VERSION_RULE).toContain("2.1.287");
		expect(MODS_VERSION_RULE).toContain("2.1.266 to 2.1.286");
		expect(MODS_VERSION_RULE).toContain("CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1");
		expect(MODS_VERSION_RULE).toMatch(/Older builds install them and they do nothing/);
		const mods = MARKETPLACE_FAQS.find((f) => f.question.includes("mods"));
		expect(mods?.answer).toContain(MODS_VERSION_RULE);
	});

	it("keeps FAQ answers short, as questions, with real sources", () => {
		for (const f of MARKETPLACE_FAQS) {
			expect(f.question.endsWith("?"), f.question).toBe(true);
			const n = words(f.answer);
			expect(n, f.question).toBeGreaterThanOrEqual(25);
			expect(n, f.question).toBeLessThanOrEqual(60);
			for (const id of f.cites) expect(SOURCES[id], id).toBeDefined();
		}
	});

	it("renders the FAQ text it ships as JSON-LD, from one list", () => {
		expect(pageSrc).toContain("faqPageNode(MARKETPLACE_FAQS)");
		expect(pageSrc).toContain("MARKETPLACE_FAQS.map");
	});

	it("links the ork-alpha install section and the mods pages", () => {
		expect(ALPHA_ANCHOR).toBe(
			"/docs/getting-started/installation#prerelease-channel-claude-code",
		);
		expect(MODS_PAGE).toBe("/docs/getting-started/claude-code/mods");
		expect(pageSrc).toContain("ALPHA_ANCHOR");
		expect(pageSrc).toContain("MODS_PAGE");
	});

	it("cites only Anthropic documentation hosts", () => {
		for (const s of Object.values(SOURCES)) {
			expect(new URL(s.url).hostname).toBe("code.claude.com");
		}
	});
});
