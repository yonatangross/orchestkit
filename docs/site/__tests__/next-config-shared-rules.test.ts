// @vitest-environment node
//
// next.config.mjs calls createMDX() at load time, and createMDX() regenerates the Fumadocs output and
// recompiles source.config.ts into .source/. A test that imports the config therefore runs that generation
// in its own worker, next to every other worker doing the same (issue 5855: one such test stalled for the
// whole 5 s limit in CI). The rewrites and headers live in lib/site-http-rules.mjs, which tests import
// directly. This file is the one place that loads the real next.config.mjs, with createMDX replaced by an
// identity wrapper so nothing is generated, to prove the config serves exactly what that module returns.

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// A personal PostHog key would make the config load the upload wrapper; this test is about the rules.
vi.hoisted(() => {
	delete process.env.POSTHOG_API_KEY;
});

// A plain recorder, not vi.fn: the load happens at import time, before any test body runs.
const mdx = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("fumadocs-mdx/next", () => ({
	createMDX: (...args: unknown[]) => {
		mdx.calls.push(args);
		return (config: unknown) => config;
	},
}));

vi.mock("../lib/site-http-rules.mjs", async (importOriginal) => {
	const real = await importOriginal<typeof import("../lib/site-http-rules.mjs")>();
	return {
		siteHeaders: vi.fn(real.siteHeaders),
		siteRewrites: vi.fn(real.siteRewrites),
	};
});

import { siteHeaders, siteRewrites } from "../lib/site-http-rules.mjs";
import nextConfig from "../next.config.mjs";

const SITE = resolve(__dirname, "..");

describe("next.config.mjs serves the shared rules", () => {
	it("loads without generating: createMDX is the stub, called once, with no arguments", () => {
		expect(mdx.calls).toEqual([[]]);
		expect(process.env._FUMADOCS_MDX).toBeUndefined();
	});

	it("headers() returns what siteHeaders() returned, not a copy", async () => {
		const served = await nextConfig.headers();
		const calls = vi.mocked(siteHeaders).mock.results;
		expect(calls).toHaveLength(1);
		expect(served).toBe(calls[0].value);
		expect(served.length).toBeGreaterThan(0);
	});

	it("rewrites() returns what siteRewrites() returned, not a copy", async () => {
		const served = await nextConfig.rewrites();
		const calls = vi.mocked(siteRewrites).mock.results;
		expect(calls).toHaveLength(1);
		expect(served).toBe(calls[0].value);
		expect(served.length).toBeGreaterThan(0);
	});

	it("declares no rule inline, so a rule added here cannot bypass the shared module", () => {
		const text = readFileSync(resolve(SITE, "next.config.mjs"), "utf8");
		expect(text).not.toMatch(/\bsource:\s*["'`]/);
		expect(text).not.toMatch(/\bkey:\s*["'`]/);
	});
});

describe("no other test loads next.config.mjs", () => {
	it("imports the shared module instead", () => {
		const importsConfig = /(?:from|import\s*\(|require\s*\()\s*["'`][^"'`]*next\.config(?:\.mjs)?["'`]/;
		const offenders = readdirSync(resolve(SITE, "__tests__"), { recursive: true, encoding: "utf8" })
			.filter((file) => /\.(?:test\.)?(?:ts|tsx|mjs|js)$/.test(file))
			.filter((file) => file !== "next-config-shared-rules.test.ts")
			.filter((file) => importsConfig.test(readFileSync(resolve(SITE, "__tests__", file), "utf8")));
		expect(offenders).toEqual([]);
	});
});
