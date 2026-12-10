// The real posthog-js 1.453.1 through startPostHog, with no mock: the transport options the cookieless client starts
// with (disable_beacon and fetch_options in lib/posthog-loader.ts COOKIELESS_OVERRIDES) are what the SDK reads on every
// request, so the upgrade after Allow puts the default transport back with set_config. That the cookieless queue goes
// out by fetch with no Referer is read from the SDK source (the request function reads config.disable_beacon and
// config.fetch_options at dispatch); the SDK sends nothing under the test DOM, so no packet is captured here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_EVENT } from "@/lib/analytics-consent";

const KEY = "phc_transport_test";

beforeEach(() => {
	vi.resetModules();
	localStorage.clear();
});
afterEach(async () => {
	const loader = await import("@/lib/posthog-loader");
	loader.stopPostHog();
	localStorage.clear();
});

async function started() {
	const { startPostHog } = await import("@/lib/posthog-loader");
	startPostHog(KEY, {});
	const posthog = (await import("posthog-js")).default;
	await vi.waitFor(() => expect(posthog.__loaded).toBe(true));
	return posthog;
}

describe("the PostHog transport options", () => {
	it("the cookieless client starts with no beacon and a no-referrer fetch", async () => {
		const posthog = await started();
		expect(posthog.config.disable_beacon).toBe(true);
		expect(posthog.config.fetch_options).toEqual({ referrerPolicy: "no-referrer" });
	});

	it("after Allow the SDK transport is the default again: beacons allowed, the SDK's own fetch policy", async () => {
		const posthog = await started();
		localStorage.setItem("cookie-consent", "accepted");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(posthog.config.disable_beacon).toBe(false));
		expect(posthog.config.fetch_options).toEqual({});
	});
});
