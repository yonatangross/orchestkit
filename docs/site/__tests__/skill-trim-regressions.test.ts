/**
 * Three things a skill trim broke (PR #5607 review): a config key the skill
 * stopped reading, a published reference URL with no page, and phase headings
 * the flow generator no longer read.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { siteRedirects } from "../lib/site-redirects.mjs";

const SITE = path.resolve(__dirname, "..");
const ROOT = path.resolve(SITE, "../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

describe("skill trim regressions", () => {
	it("release-sync reads every key the checked-in config holds", () => {
		const keys = Object.keys(JSON.parse(read(".claude/release-sync-config.json")));
		const skill = read("src/skills/release-sync/SKILL.md");
		expect(keys.length).toBeGreaterThan(0);
		expect(keys.filter((k) => !skill.includes(k))).toEqual([]);
	});

	it("the old per-file Implement references URLs redirect to a page that exists", () => {
		const source = "/docs/reference/skills/implement/references/:file";
		const rule = siteRedirects().find((r) => r.source === source && !("has" in r));
		expect(rule?.destination).toBe("/docs/reference/skills/implement/references");
		const pages = path.join(SITE, "content/docs/reference/skills/implement");
		expect(existsSync(path.join(pages, "index.mdx"))).toBe(true);
		expect(existsSync(path.join(pages, "references.mdx"))).toBe(true);
	});

	it("no numbered step heading uses a separator the flow generator skips", () => {
		const skills = path.join(ROOT, "src/skills");
		const bad: string[] = [];
		let seen = 0;
		for (const name of readdirSync(skills)) {
			const file = path.join(skills, name, "SKILL.md");
			if (!existsSync(file)) continue;
			seen++;
			for (const line of readFileSync(file, "utf8").split("\n")) {
				if (/^#{2,3}\s+(?:STEP|Step|Phase)\s+-?[0-9.]+[a-z]?\s*[,;]/.test(line)) bad.push(`${name}: ${line}`);
			}
		}
		expect(seen).toBeGreaterThan(50);
		expect(bad).toEqual([]);
	});
});
