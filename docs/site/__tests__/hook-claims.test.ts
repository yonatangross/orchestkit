// From 13.0.0 `ork` has no hooks. These sentences promised otherwise and were
// removed; none may come back. A plain list, not a check of what a text means.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(process.cwd(), "../..");
const FILES = execFileSync(
	"git",
	["ls-files", "-z", "README.md", "docs/site/app", "docs/site/components", "docs/site/content", "docs/site/lib", "src/skills", "src/agents"],
	{ cwd: ROOT, encoding: "utf8" },
)
	.split("\0")
	.filter((f) => /\.(?:tsx?|mdx?|mjs)$/.test(f) && !f.includes("/generated/") && !f.includes("CHANGELOG"));

const REMOVED = [
	"lifecycle hooks included",
	"Hooks run regardless of framework",
	"batch-change discipline",
	"hooks that fire without being asked",
	"to block a commit that skips tests",
	"Hooks analyze prompt",
	"Gates that run on every tool call",
	"Every action, inspected",
	"Hooks: 0 active",
	"Session namer",
	"spend-consent gate",
	"sleep-guard hook",
	"PostCompact hook re-injects",
	"PostCompact hook already re-injects",
	"blocked by safety hook",
	"effort-detector hook",
	"effort-aware context budgeting hook",
	"quality-gate hooks",
	"in one plugin: parallel-agent feature implementation and PR review, fail-closed",
];

const flat = (text: string) => text.replace(/\{" "\}/g, " ").replace(/\s+/g, " ").toLowerCase();

describe("removed hook claims", () => {
	const texts = FILES.map((file) => ({ file, text: flat(readFileSync(join(ROOT, file), "utf8")) }));

	it("reads the pages and the skills", () => {
		expect(texts.length).toBeGreaterThan(500);
	});

	it.each(REMOVED)("does not say: %s", (claim) => {
		expect(texts.filter((t) => t.text.includes(flat(claim))).map((t) => t.file)).toEqual([]);
	});
});
