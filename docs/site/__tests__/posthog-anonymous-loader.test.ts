// Which PostHog client the anonymous rule applies to: the cookieless one, from its first captured event (posthog-js
// captures the page view inside init()), and not the consented one, whether it starts consented or is upgraded in
// place after Allow (lib/posthog-loader.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_EVENT } from "@/lib/analytics-consent";

const KEY = "phc_anonymous_test";
type Capture = { event: string; properties?: Record<string, unknown> };
let initOpts: Record<string, unknown> = {};

function bootMock() {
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
			capture: vi.fn(),
		};
		return { default: ph };
	});
}

const VIEW: Capture = {
	event: "$pageview",
	properties: {
		$current_url: "https://review.test/docs?q=CURRENT#FRAG",
		$referrer: "https://from.test/entry?q=PREVIOUS",
		$session_entry_url: "https://review.test/docs?q=CURRENT#FRAG",
		$session_entry_referrer: "https://from.test/entry?q=PREVIOUS",
		utm_source: "PRIVATE",
	},
};

beforeEach(() => {
	initOpts = {};
	vi.resetModules();
	localStorage.clear();
	bootMock();
});
afterEach(async () => {
	const loader = await import("@/lib/posthog-loader");
	loader.stopPostHog();
	vi.doUnmock("posthog-js");
	localStorage.clear();
});

async function beforeSend() {
	await vi.waitFor(() => expect(typeof initOpts.before_send).toBe("function"));
	return initOpts.before_send as (e: Capture | null) => Capture | null;
}

describe("PostHog before_send and the anonymous rule", () => {
	it("cookieless (no choice yet): the page view carries no query string, fragment or campaign property", async () => {
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		const out = (await beforeSend())(VIEW);
		expect(JSON.stringify(out)).not.toMatch(/CURRENT|PREVIOUS|FRAG|PRIVATE/);
		expect(out?.properties?.$current_url).toBe("https://review.test/docs");
	});

	// The allowlist, through the real before_send of the cookieless client: a property the SDK sets that the code has
	// never heard of is dropped, and so is the e-mail path of the previous page view that posthog-js records.
	it("cookieless: a property the SDK sets that is not on the allowlist is dropped, and $prev_pageview_pathname is cleaned", async () => {
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		const out = (await beforeSend())({
			event: "$pageview",
			properties: {
				token: KEY,
				distinct_id: "d1",
				$current_url: "https://orchestkit.dev/docs",
				$prev_pageview_pathname: "/people/me%40example.test",
				$session_entry_url: "https://orchestkit.dev/people/me%40example.test",
				$a_property_from_a_later_sdk: "me@example.test",
			},
		});
		expect(out?.properties).toEqual({
			token: KEY,
			distinct_id: "d1",
			$current_url: "https://orchestkit.dev/docs",
			$prev_pageview_pathname: "/people/example.test",
		});
	});

	// sendBeacon takes no referrer policy, so the queue that posthog-js flushes on pagehide would carry the page's
	// Referer (the query string included) to /ingest, which the site rewrites to PostHog.
	it("cookieless: no sendBeacon, and the SDK fetch carries no Referer", async () => {
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await beforeSend();
		expect(initOpts.disable_beacon).toBe(true);
		expect(initOpts.fetch_options).toEqual({ referrerPolicy: "no-referrer" });
	});

	// Stored Allow with Do Not Track or Global Privacy Control: the full client's remote-config and flags requests would
	// still go out (with a distinct id and the page query in the Referer) although it captures nothing.
	it.each([
		["Do Not Track", "doNotTrack", "1"],
		["Global Privacy Control", "globalPrivacyControl", true],
	] as const)("stored Allow with %s: PostHog is not initialised at all", async (_name, key, value) => {
		localStorage.setItem("cookie-consent", "accepted");
		Object.defineProperty(navigator, key, { value, configurable: true });
		try {
			const { startPostHog } = await import("@/lib/posthog-loader");
			startPostHog(KEY, {});
			await new Promise((r) => setTimeout(r, 60));
			const ph = (await import("posthog-js")).default as unknown as { init: ReturnType<typeof vi.fn> };
			expect(ph.init).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(navigator, key, { value: undefined, configurable: true });
		}
	});

	it("no choice with Do Not Track: nothing is initialised either", async () => {
		Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
		try {
			const { startPostHog } = await import("@/lib/posthog-loader");
			startPostHog(KEY, {});
			await new Promise((r) => setTimeout(r, 60));
			const ph = (await import("posthog-js")).default as unknown as { init: ReturnType<typeof vi.fn> };
			expect(ph.init).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
		}
	});

	// posthog-js fetches its remote config at init and asks for flags when the config arrives: a Decline while the config
	// is still pending must switch the flags request off, or it starts after the visitor said no.
	it("withdrawing Allow while the config is pending switches the flags request off", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await beforeSend();
		const ph = (await import("posthog-js")).default as unknown as {
			set_config: ReturnType<typeof vi.fn>;
			opt_out_capturing: ReturnType<typeof vi.fn>;
		};
		localStorage.setItem("cookie-consent", "declined");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(ph.opt_out_capturing).toHaveBeenCalled());
		expect(ph.set_config).toHaveBeenCalledWith(expect.objectContaining({ advanced_disable_flags: true }));
		// The remote config can still start extension scripts (surveys, dead clicks, web vitals); each is a script load
		// that carries the page Referer, which the fetch guard cannot see. The local config wins over the remote one.
		expect(ph.set_config).toHaveBeenCalledWith(
			expect.objectContaining({ disable_surveys: true, capture_dead_clicks: false, capture_performance: false }),
		);
	});

	// The withdraw branch switches the flags request off on the live config; a client that started consented has no
	// init value to override it, so the re-Allow must put it back or that client never asks for flags again.
	it("Decline then Allow again on the same page load: the flags request is back on", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await beforeSend();
		const ph = (await import("posthog-js")).default as unknown as {
			set_config: ReturnType<typeof vi.fn>;
			opt_out_capturing: ReturnType<typeof vi.fn>;
			opt_in_capturing: ReturnType<typeof vi.fn>;
		};
		localStorage.setItem("cookie-consent", "declined");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(ph.opt_out_capturing).toHaveBeenCalled());
		expect(ph.set_config).toHaveBeenLastCalledWith(expect.objectContaining({ advanced_disable_flags: true }));
		localStorage.setItem("cookie-consent", "accepted");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(ph.opt_in_capturing).toHaveBeenCalled());
		expect(ph.set_config).toHaveBeenLastCalledWith(expect.objectContaining({ advanced_disable_flags: false }));
	});

	it("a client that starts consented keeps the SDK transport as it was", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await beforeSend();
		expect(initOpts.disable_beacon).not.toBe(true);
		expect(initOpts.fetch_options).toBeUndefined();
	});

	it("the cookieless client upgraded after Allow gets the SDK transport back", async () => {
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		await beforeSend();
		const ph = (await import("posthog-js")).default as unknown as { set_config: ReturnType<typeof vi.fn> };
		localStorage.setItem("cookie-consent", "accepted");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(ph.set_config).toHaveBeenCalled());
		expect(ph.set_config).toHaveBeenCalledWith(expect.objectContaining({ disable_beacon: false, fetch_options: {} }));
	});

	it("a client that starts consented sends the page view as it is", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		const out = (await beforeSend())(VIEW);
		expect(out).toBe(VIEW);
	});

	it("the cookieless client upgraded in place after Allow sends it as it is from then on", async () => {
		const { startPostHog } = await import("@/lib/posthog-loader");
		startPostHog(KEY, {});
		const send = await beforeSend();
		expect(JSON.stringify(send(VIEW))).not.toContain("CURRENT");
		await vi.waitFor(async () => {
			const ph = (await import("posthog-js")).default as unknown as { init: ReturnType<typeof vi.fn> };
			expect(ph.init).toHaveBeenCalled();
		});
		localStorage.setItem("cookie-consent", "accepted");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(send(VIEW)).toBe(VIEW));
	});
});
