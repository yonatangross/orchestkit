// A dead link visited again after a live page is a second `page_not_found`.
// The sequence the Codex HOLD on #5579 (at d794d3ec) named: missing, valid,
// same missing. A module-wide "last path sent" dedupe dropped the second event
// because nothing cleared it on the valid page. One rendered visit is one
// beacon call (components/page-not-found-beacon.tsx), so the loader must send
// every call it gets. Imports only lib/posthog-loader, so the same file runs
// against the code before and after the fix.

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const KEY = "phc_not_found_revisit";
const DEAD = "/docs/reference/skills/sql-analysis";

type Capture = { event: string; properties?: Record<string, unknown> };
let initOpts: Record<string, unknown> = {};
const capture = vi.fn();

beforeEach(() => {
	vi.resetModules();
	localStorage.clear();
	document.body.innerHTML = "";
	capture.mockClear();
	vi.doMock("posthog-js", () => ({
		default: {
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
		},
	}));
});

afterEach(async () => {
	const loader = await import("@/lib/posthog-loader");
	loader.stopPostHog();
	vi.doUnmock("posthog-js");
	localStorage.clear();
	document.body.innerHTML = "";
});

it("missing, valid, same missing: the second visit to the dead link is sent", async () => {
	const { startPostHog, capturePageNotFound } = await import("@/lib/posthog-loader");
	startPostHog(KEY, {});
	await vi.waitFor(() => expect(typeof initOpts.before_send).toBe("function"));
	await new Promise((r) => setTimeout(r, 30));
	const beforeSend = initOpts.before_send as (e: Capture | null) => Capture | null;

	// 1. The dead link renders the 404 page: one event.
	capturePageNotFound(DEAD);
	expect(capture).toHaveBeenCalledTimes(1);

	// 2. A live page: its page view goes through and no 404 event is sent.
	const live: Capture = { event: "$pageview", properties: { $current_url: "https://orchestkit.dev/" } };
	expect(beforeSend(live)).toBe(live);
	expect(capture).toHaveBeenCalledTimes(1);

	// 3. The same dead link again: a new visit, a second event.
	capturePageNotFound(DEAD);
	expect(capture).toHaveBeenCalledTimes(2);
	expect(capture).toHaveBeenNthCalledWith(2, "page_not_found", { path: DEAD });
});
