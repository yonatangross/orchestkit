// Fixes from the 2026-12-04 site analytics audit that need no browser:
// the retired release-channels URL, the chunk-reload guard, the install page
// meta description, and the homepage canonical.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { compile, match } from "next/dist/compiled/path-to-regexp";
import { siteRedirects } from "@/lib/site-redirects.mjs";

// next/font is a build-time transform; importing the root layout for its
// `metadata` export throws without this stub.
vi.mock("next/font/google", () => ({
	Geist: () => ({ variable: "--font-geist", className: "geist" }),
	Geist_Mono: () => ({ variable: "--font-geist-mono", className: "geist-mono" }),
}));

import { isChunkLoadError, reloadOnceOnChunkError } from "@/lib/chunk-reload";
import { docsSearchDescription } from "@/lib/search-copy";
import { metadata as homeMetadata } from "@/app/(home)/page";
import { metadata as rootMetadata } from "@/app/layout";
import { SITE } from "@/lib/constants";

type Redirect = { source: string; destination: string; has?: unknown[]; permanent?: boolean };

describe("release-channels redirect", () => {
	it("sends the removed page to the install page", () => {
		const rule = (siteRedirects([]) as Redirect[]).find(
			(r) => !r.has && match(r.source, { strict: true })("/docs/getting-started/release-channels"),
		);
		expect(rule).toBeDefined();
		expect(compile((rule as Redirect).destination)({})).toBe("/docs/getting-started/installation");
	});

	it("lands on a page that exists", () => {
		const page = join(process.cwd(), "content/docs/getting-started/installation.mdx");
		expect(readFileSync(page, "utf8").length).toBeGreaterThan(0);
	});
});

describe("isChunkLoadError", () => {
	it("recognises webpack's chunk failures", () => {
		const named = new Error("boom");
		named.name = "ChunkLoadError";
		expect(isChunkLoadError(named)).toBe(true);
		expect(isChunkLoadError(new Error("Loading chunk 4123 failed."))).toBe(true);
		expect(isChunkLoadError(new Error("Loading CSS chunk app-layout failed."))).toBe(true);
		expect(isChunkLoadError("ChunkLoadError: Loading chunk 9 failed")).toBe(true);
	});

	it("ignores every other error", () => {
		expect(isChunkLoadError(new TypeError("e.getTotalLength is not a function"))).toBe(false);
		expect(isChunkLoadError(undefined)).toBe(false);
		expect(isChunkLoadError({ message: "Loading chunk 1 failed" })).toBe(false);
	});
});

describe("reloadOnceOnChunkError", () => {
	const reload = vi.fn();
	const original = Object.getOwnPropertyDescriptor(window, "location") as PropertyDescriptor;

	beforeEach(() => {
		reload.mockClear();
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...window.location, reload },
		});
		window.history.replaceState(null, "");
	});

	afterEach(() => {
		Object.defineProperty(window, "location", original);
	});

	it("reloads once, then leaves the page alone (no reload loop)", () => {
		const err = new Error("Loading chunk 77 failed.");
		expect(reloadOnceOnChunkError(err)).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
		// The reload keeps the history entry, and the flag with it.
		expect(reloadOnceOnChunkError(err)).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("keeps the router's own history state and stores nothing", () => {
		window.history.replaceState({ tree: "t" }, "");
		reloadOnceOnChunkError(new Error("Loading chunk 5 failed."));
		expect(window.history.state).toMatchObject({ tree: "t", __orkChunkReloaded: true });
		expect(localStorage.length).toBe(0);
		expect(sessionStorage.length).toBe(0);
		expect(document.cookie).toBe("");
	});

	it("does not reload for other errors", () => {
		expect(reloadOnceOnChunkError(new Error("nope"))).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});
});

describe("install page meta description", () => {
	it("keeps skills.sh whole and starts on a capital letter", () => {
		const src = readFileSync(join(process.cwd(), "content/docs/getting-started/installation.mdx"), "utf8");
		const raw = (src.match(/^description:\s*"(.*)"$/m)?.[1] ?? "").trim();
		expect(raw).toContain("skills.sh");
		const out = docsSearchDescription(["getting-started", "installation"], raw);
		expect(out).toMatch(/^Copy one install command/);
		expect(out).not.toMatch(/^sh\./);
		expect(out.length).toBeGreaterThanOrEqual(140);
		expect(out.length).toBeLessThanOrEqual(160);
	});

	it("keeps a page with version numbers in range (Python Backend, was Multimodal LLM on #5579)", () => {
		const src = readFileSync(join(process.cwd(), "content/docs/reference/skills/python-backend.mdx"), "utf8");
		const raw = (src.match(/^description:\s*"(.*)"$/m)?.[1] ?? "").trim();
		expect(raw).toContain("SQLAlchemy 2.0");
		const out = docsSearchDescription(["reference", "skills", "python-backend"], raw);
		expect(out.length).toBeGreaterThanOrEqual(140);
		expect(out.length).toBeLessThanOrEqual(160);
		expect(out).not.toMatch(/\b3\.\.\.|\bGen-4\.\.\./);
	});

	it("keeps every docs page's description at 140 to 160 characters", () => {
		const root = join(process.cwd(), "content/docs");
		const walk = (dir: string): string[] =>
			readdirSync(dir).flatMap((f) => {
				const p = join(dir, f);
				return statSync(p).isDirectory() ? walk(p) : p.endsWith(".mdx") ? [p] : [];
			});
		const out: string[] = [];
		let checked = 0;
		for (const p of walk(root)) {
			const raw = readFileSync(p, "utf8").match(/^description:\s*"(.*)"$/m)?.[1];
			if (!raw) continue;
			checked++;
			const slug = relative(root, p).replace(/\.mdx$/, "").replace(/\/index$/, "").split("/");
			const desc = docsSearchDescription(slug, raw);
			if (desc.length < 140 || desc.length > 160) out.push(`${desc.length} ${slug.join("/")}`);
		}
		expect(checked).toBeGreaterThan(180); // 2026-12-11 skill cut removed 16 skill pages
		expect(out).toEqual([]);
	});

	it("does not split a sentence at a dot inside a word", () => {
		const out = docsSearchDescription(["x"], "Install from skills.sh today. It works with 12 skills.");
		expect(out.startsWith("Install from skills.sh today.")).toBe(true);
	});
});

describe("homepage canonical", () => {
	it("is the site root, inherited from the root layout, and matches og:url", () => {
		expect(homeMetadata.alternates).toBeUndefined();
		expect(rootMetadata.alternates?.canonical).toBe(SITE.domain);
		expect(rootMetadata.openGraph?.url).toBe(SITE.domain);
	});
});
