// A dead link reports `page_not_found` {path} instead of counting as a page
// view. PostHog: before_send drops the automatic $pageview while the 404
// marker is in the document, and capturePageNotFound sends the named event,
// cookieless included (it replaces the page view, adds no storage and no
// person). Vercel Web Analytics: the one beforeSend filter of the site
// (lib/vercel-analytics-filter.ts, passed as a prop by components/site-analytics.tsx)
// drops its page view the same way. Lives in lib/page-not-found.ts,
// lib/vercel-analytics-filter.ts and lib/posthog-loader.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NOT_FOUND_ATTR,
	isNotFoundPage,
	stampNotFoundPath,
} from "@/lib/page-not-found";

const KEY = "phc_not_found_test";

type Capture = { event: string; properties?: Record<string, unknown> };
let initOpts: Record<string, unknown> = {};
const capture = vi.fn();

function bootMock() {
	capture.mockClear();
	vi.doMock("posthog-js", () => {
		const ph = {
			config: {} as Record<string, unknown>,
			init: vi.fn((_key: string, opts: Record<string, unknown>) => {
				initOpts = opts;
			}),
			opt_in_capturing: vi.fn(),
			opt_out_capturing: vi.fn(),
			set_config: vi.fn(),
			reset: vi.fn(),
			stopSessionRecording: vi.fn(),
			capture,
		};
		return { default: ph };
	});
}

const settle = () => new Promise((r) => setTimeout(r, 30));

function markNotFound() {
	const main = document.createElement("main");
	main.setAttribute(NOT_FOUND_ATTR, "");
	document.body.appendChild(main);
}

beforeEach(() => {
	vi.resetModules();
	localStorage.clear();
	document.body.innerHTML = "";
	bootMock();
});

afterEach(async () => {
	const loader = await import("@/lib/posthog-loader");
	loader.stopPostHog();
	vi.doUnmock("posthog-js");
	localStorage.clear();
	document.body.innerHTML = "";
});

describe("isNotFoundPage", () => {
	it("is true only while the 404 marker is in the document", () => {
		expect(isNotFoundPage()).toBe(false);
		markNotFound();
		expect(isNotFoundPage()).toBe(true);
	});
});

describe("PostHog before consent", () => {
	it("drops $pageview on a 404 and keeps it everywhere else", async () => {
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await vi.waitFor(() => expect(typeof initOpts.before_send).toBe("function"));
		const beforeSend = initOpts.before_send as (e: Capture | null) => Capture | null;
		const view: Capture = { event: "$pageview" };

		expect(beforeSend(view)).toBe(view);
		markNotFound();
		expect(beforeSend(view)).toBeNull();
		// Only the automatic page view is replaced; other events pass.
		const named: Capture = { event: "page_not_found" };
		expect(beforeSend(named)).toBe(named);
	});

	it("keeps a live page view while a 404 for another path is still on screen", async () => {
		// Back or Forward off a 404: PostHog captures the destination on
		// popstate before React swaps the 404 markup out (Devin on #5579).
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await vi.waitFor(() => expect(typeof initOpts.before_send).toBe("function"));
		const beforeSend = initOpts.before_send as (e: Capture | null) => Capture | null;
		markNotFound();
		stampNotFoundPath("/docs/gone");
		const live: Capture = { event: "$pageview", properties: { $current_url: "https://orchestkit.dev/" } };
		const dead: Capture = {
			event: "$pageview",
			properties: { $current_url: "https://orchestkit.dev/docs/gone?x=1" },
		};
		expect(beforeSend(live)).toBe(live);
		expect(beforeSend(dead)).toBeNull();
	});

	it("sends page_not_found with the path, cookieless, once per visit", async () => {
		const { startPostHog, capturePageNotFound } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await vi.waitFor(() => expect(initOpts.persistence).toBe("memory"));
		// init() has run; the loader sets its client on the next line.
		await settle();
		capturePageNotFound("/docs/reference/skills/sql-analysis");
		expect(capture).toHaveBeenCalledTimes(1);
		// Leaving and coming back to the same dead link is a second visit
		// (Devin on #5579): the beacon calls once per mount, so it counts.
		capturePageNotFound("/docs/reference/skills/sql-analysis");
		expect(capture).toHaveBeenCalledTimes(2);
		expect(capture).toHaveBeenCalledWith("page_not_found", {
			path: "/docs/reference/skills/sql-analysis",
		});
		// Nothing stored, no person: same rules as the page view it replaces.
		expect(localStorage.length).toBe(0);
		expect(sessionStorage.length).toBe(0);
		expect(initOpts.person_profiles).toBe("never");
	});

	it("waits for the SDK when the page reports before it has loaded", async () => {
		const { startPostHog, capturePageNotFound } = await import("@/lib/posthog-loader");
		capturePageNotFound("/gone");
		expect(capture).not.toHaveBeenCalled();
		startPostHog(KEY, {});
		await vi.waitFor(() => expect(capture).toHaveBeenCalledWith("page_not_found", { path: "/gone" }));
	});

	it("sends nothing for a visitor who declined", async () => {
		localStorage.setItem("cookie-consent", "declined");
		const { startPostHog, capturePageNotFound } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		capturePageNotFound("/gone");
		await settle();
		expect(capture).not.toHaveBeenCalled();
	});
});

describe("Vercel Web Analytics filter", () => {
	// With consent given only the 404 rule applies; the privacy rules for visitors without consent are in
	// vercel-analytics-filter.test.ts.
	it("drops the page view on a 404 only", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		try {
			const { vercelBeforeSend: filter } = await import("@/lib/vercel-analytics-filter");
			const view = { type: "pageview", url: "/x" };
			const custom = { type: "event", url: "/x" };

			expect(filter(view)).toBe(view);
			markNotFound();
			expect(filter(view)).toBeNull();
			expect(filter(custom)).toBe(custom);
			// Once the beacon stamps the marker, only that path is dropped.
			stampNotFoundPath("/x");
			expect(filter(view)).toBeNull();
			const live = { type: "pageview", url: "https://orchestkit.dev/" };
			expect(filter(live)).toBe(live);
		} finally {
			localStorage.removeItem("cookie-consent");
		}
	});

	it("the site has one beforeSend: the window.va queue registration is gone", async () => {
		const mod = (await import("@/lib/page-not-found")) as Record<string, unknown>;
		expect(mod.registerVercelNotFoundFilter).toBeUndefined();
	});
});
