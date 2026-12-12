/**
 * Every /ork:<name> the site shows must be a command a reader can type.
 *
 * A skill surfaces as /ork:<name> only when src/skills/<name>/SKILL.md says
 * `user-invocable: true`, and a skill tagged `deprecated` is an alias kept for
 * people who still type the old name, so the site must not advertise it. The
 * 2026-12-05 hand audit found the home cookbook showing /ork:demo-producer
 * (not invocable) and /ork:design-ship (deprecated alias). Nothing failed,
 * because scripts/check-readme-commands.mjs reads README.md only.
 *
 * Scope: hand-written site sources under lib/ and components/ (lib/generated/
 * is rebuilt from src/ and is skipped), plus the "Take it to your agent" card
 * ids in lib/agent-take.ts, which render as commands without the /ork: prefix.
 * Frontmatter is read from disk on every run; no skill list is hardcoded.
 *
 * Escape hatch: a line holding "site-cmd-ignore" is skipped, for a command
 * that is named on purpose (a removal notice, for example).
 */
import { readFileSync, readdirSync, existsSync, statSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { TAKE_SKILLS } from "@/lib/agent-take";

const SITE = path.resolve(__dirname, "..");
const REPO = path.resolve(SITE, "..", "..");
const SKILLS = path.join(REPO, "src", "skills");
const SCAN_DIRS = ["lib", "components"];
const SKIP_DIRS = new Set(["generated", "node_modules", "__tests__"]);
const EXT = /\.(ts|tsx|mdx?)$/;
const CMD_RE = /\/ork:([a-z0-9][a-z0-9-]*)/g;
const IGNORE = "site-cmd-ignore";

type Skill = { exists: false } | { exists: true; invocable: boolean; deprecated: boolean };

function frontmatter(text: string): string {
	if (!text.startsWith("---")) return "";
	return text.slice(3).split(/^---\s*$/m)[0] ?? "";
}

/** Exported for the planted-break check below. */
export function readSkill(name: string, root = SKILLS): Skill {
	const file = path.join(root, name, "SKILL.md");
	if (!existsSync(file)) return { exists: false };
	const fm = frontmatter(readFileSync(file, "utf8"));
	const invocable = /^user-invocable:\s*true\s*$/m.test(fm);
	// tags is a comma string under metadata (or top level); also accept a YAML list.
	const tagLine = fm.match(/^\s*tags:\s*(.*)$/m)?.[1] ?? "";
	const listItems = [...fm.matchAll(/^\s*-\s*["']?([a-z0-9-]+)["']?\s*$/gm)].map((m) => m[1]);
	const tags = [...tagLine.replace(/[[\]"'{}]/g, "").split(","), ...listItems].map((t) => t.trim());
	return { exists: true, invocable, deprecated: tags.includes("deprecated") };
}

function walk(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		if (SKIP_DIRS.has(entry)) continue;
		const full = path.join(dir, entry);
		if (statSync(full).isDirectory()) walk(full, out);
		else if (EXT.test(entry)) out.push(full);
	}
	return out;
}

export type Use = { where: string; name: string };

export function siteCommandUses(siteRoot = SITE): Use[] {
	const uses: Use[] = [];
	for (const d of SCAN_DIRS) {
		for (const file of walk(path.join(siteRoot, d))) {
			readFileSync(file, "utf8")
				.split("\n")
				.forEach((line, i) => {
					if (line.includes(IGNORE)) return;
					for (const [, name] of line.matchAll(CMD_RE)) {
						uses.push({ where: `${path.relative(siteRoot, file)}:${i + 1}`, name });
					}
				});
		}
	}
	return uses;
}

export function problems(uses: Use[], root = SKILLS): string[] {
	const out: string[] = [];
	for (const { where, name } of uses) {
		const s = readSkill(name, root);
		if (!s.exists) out.push(`${where} /ork:${name}: no src/skills/${name}/SKILL.md`);
		else if (!s.invocable) out.push(`${where} /ork:${name}: user-invocable is not true`);
		else if (s.deprecated) out.push(`${where} /ork:${name}: tagged deprecated (alias)`);
	}
	return out;
}

describe("site command drift", () => {
	it("reads real frontmatter (sanity: known invocable, known alias, known non-invocable)", () => {
		expect(readSkill("implement")).toEqual({ exists: true, invocable: true, deprecated: false });
		expect(readSkill("analytics")).toMatchObject({ exists: true, invocable: false });
		// No real alias is left since the 2026-12-11 skill cut removed dream; plant one.
		const tmp = mkdtempSync(path.join(os.tmpdir(), "site-cmd-"));
		mkdirSync(path.join(tmp, "old-alias"));
		writeFileSync(
			path.join(tmp, "old-alias", "SKILL.md"),
			'---\nname: old-alias\nuser-invocable: true\nmetadata:\n  tags: "memory, deprecated"\n---\n',
		);
		expect(readSkill("old-alias", tmp)).toEqual({ exists: true, invocable: true, deprecated: true });
	});

	it("finds the home cookbook commands", () => {
		const uses = siteCommandUses();
		expect(uses.some((u) => u.where.startsWith("lib/home-recipes.ts"))).toBe(true);
	});

	it("every /ork:<name> in site lib/ and components/ is invocable and not deprecated", () => {
		expect(problems(siteCommandUses())).toEqual([]);
	});

	it("every 'Take it to your agent' card is invocable and not deprecated", () => {
		const uses = TAKE_SKILLS.map((s) => ({ where: "lib/agent-take.ts TAKE_SKILLS", name: s.id }));
		expect(problems(uses)).toEqual([]);
	});
});
