// posthog-js 1.453.1 copies globalThis.fetch into a module constant when it is first evaluated, and its batch sender
// calls that copy. The guard in lib/posthog-loader.ts wraps window.fetch before the dynamic import, so the SDK sees the
// wrapped one. A static (non-type) import of posthog-js anywhere else would evaluate it earlier, before the guard, and
// the batch flush after a Decline would go out through the unwrapped fetch. A type-only import is erased and is fine.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SITE = resolve(__dirname, "..");
const DIRS = ["app", "components", "lib", "hooks", "scripts"];
const TOP = ["instrumentation-client.ts", "instrumentation.ts", "middleware.ts", "proxy.ts"];
const ALLOWED = "lib/posthog-loader.ts";

function sources(dir: string): string[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	return entries.flatMap((name) => {
		if (name === "node_modules" || name === "generated" || name === ".next") return [];
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.(ts|tsx|mjs|js|jsx)$/.test(name) ? [path] : [];
	});
}

/** Runtime references to posthog-js: a value import, a dynamic import, a require, a side-effect import, an export from. */
function runtimeImports(code: string): string[] {
	const found: string[] = [];
	const patterns = [
		/(^|\n)\s*import\s+(?!type\b)[^;]*?from\s*["']posthog-js[^"']*["']/g,
		/(^|\n)\s*import\s*["']posthog-js[^"']*["']/g,
		/(^|\n)\s*export\s+(?!type\b)[^;]*?from\s*["']posthog-js[^"']*["']/g,
		/\bimport\(\s*["']posthog-js[^"']*["']\s*\)/g,
		/\brequire\(\s*["']posthog-js[^"']*["']\s*\)/g,
	];
	for (const re of patterns) for (const m of code.matchAll(re)) found.push(m[0].trim());
	return found;
}

describe("posthog-js is evaluated only after the ingest guard", () => {
	const files = [...DIRS.flatMap((d) => sources(join(SITE, d))), ...TOP.map((f) => join(SITE, f))].filter((f) => {
		try {
			return statSync(f).isFile();
		} catch {
			return false;
		}
	});

	it("scans the site sources (the scan is not empty)", () => {
		expect(files.length).toBeGreaterThan(20);
		expect(files.map((f) => relative(SITE, f))).toContain(ALLOWED);
	});

	it("the loader imports it only dynamically", () => {
		const loader = runtimeImports(readFileSync(join(SITE, ALLOWED), "utf8"));
		expect(loader).toEqual(['import("posthog-js")']);
	});

	it("no other file imports it at runtime", () => {
		const offenders = files
			.filter((f) => relative(SITE, f) !== ALLOWED)
			.flatMap((f) => runtimeImports(readFileSync(f, "utf8")).map((hit) => `${relative(SITE, f)}: ${hit}`));
		expect(offenders).toEqual([]);
	});

	it("the scan itself sees each kind of import (control)", () => {
		expect(runtimeImports('import posthog from "posthog-js";')).toHaveLength(1);
		expect(runtimeImports('import { usePostHog } from "posthog-js/react";')).toHaveLength(1);
		expect(runtimeImports('import "posthog-js";')).toHaveLength(1);
		expect(runtimeImports('const p = await import("posthog-js");')).toHaveLength(1);
		expect(runtimeImports('const p = require("posthog-js");')).toHaveLength(1);
		expect(runtimeImports('export { default } from "posthog-js";')).toHaveLength(1);
		expect(runtimeImports('import type { PostHog } from "posthog-js";')).toHaveLength(0);
		expect(runtimeImports('export type { PostHog } from "posthog-js";')).toHaveLength(0);
	});
});
