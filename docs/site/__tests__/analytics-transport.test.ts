// An anonymous first-party request must not carry cookies: a returning visitor who allowed analytics once still has
// the PostHog cookie (device id and the full addresses of an earlier page), and a same-origin fetch sends it by default.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendAnalytics } from "@/lib/analytics-transport";

let fetched: ReturnType<typeof vi.fn>;

beforeEach(() => {
	fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
	vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

const initOfCall = () => (fetched.mock.calls[0] as unknown as [string, RequestInit])[1];

describe("sendAnalytics credentials", () => {
	it("anonymous: the fetch omits credentials, so no cookie is sent", () => {
		sendAnalytics("{}", false, "/api/analytics");
		expect(initOfCall().credentials).toBe("omit");
	});

	it("consented fetch fallback: no credentials option, exactly as before", () => {
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true, writable: true });
		sendAnalytics("{}", true, "/api/analytics");
		expect(initOfCall().credentials).toBeUndefined();
	});
});
