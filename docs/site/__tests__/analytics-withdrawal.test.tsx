// Withdrawal is as easy as Allow: one visible click in the footer while analytics is
// on, and it stops the beacons, stops PostHog (through the choice event) and deletes
// the hq_ref cookie.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/posthog-mirror", () => ({ mirrorToPostHog: vi.fn() }));

import { AnalyticsChoiceControl } from "@/components/analytics-choice-control";
import { SiteFooter } from "@/components/site-footer";
import {
	CONSENT_EVENT,
	REF_COOKIE,
	analyticsEndpoint,
	setAnalyticsConsent,
} from "@/lib/analytics-consent";
import { track } from "@/lib/search-beacon";

function cookieIsSet(): boolean {
	return new RegExp(`${REF_COOKIE}=[^;]+`).test(document.cookie);
}

describe("withdrawal is one click and total", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		document.cookie = `${REF_COOKIE}=readme; Path=/`;
		Object.defineProperty(navigator, "sendBeacon", {
			value: vi.fn(() => true),
			configurable: true,
			writable: true,
		});
		// After Stop a beacon is anonymous and goes out with fetch; this test reads it from the same recorder.
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			navigator.sendBeacon(url, new Blob([String(init.body)], { type: "application/json" }));
			return Promise.resolve(new Response(null, { status: 204 }));
		});
	});
	afterEach(() => {
		cleanup();
		setAnalyticsConsent(null);
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it("the control is absent before a choice and after Decline", () => {
		const { rerender } = render(<AnalyticsChoiceControl />);
		expect(screen.queryByRole("button", { name: "Stop analytics" })).toBeNull();
		act(() => setAnalyticsConsent("declined"));
		rerender(<AnalyticsChoiceControl />);
		expect(screen.queryByRole("button", { name: "Stop analytics" })).toBeNull();
	});

	it("after Allow it shows in the footer, and ONE click stops everything", () => {
		act(() => setAnalyticsConsent("accepted"));
		document.cookie = `${REF_COOKIE}=readme; Path=/`;
		const events: string[] = [];
		window.addEventListener(CONSENT_EVENT, () => events.push("choice"));
		render(<SiteFooter />);
		const stop = screen.getByRole("button", { name: "Stop analytics" });
		expect(analyticsEndpoint()).toBe("/api/analytics?consent=1");
		expect(cookieIsSet()).toBe(true);

		act(() => stop.click());

		expect(localStorage.getItem("cookie-consent")).toBe("declined");
		// PostHog's loader follows this event and stops capture.
		expect(events).toEqual(["choice"]);
		// First-party beacons are anonymous from the next send.
		expect(analyticsEndpoint()).toBe("/api/analytics");
		track("install_copied", { host: "claude", surface: "hero" });
		const sendBeacon = navigator.sendBeacon as unknown as ReturnType<typeof vi.fn>;
		expect(sendBeacon.mock.calls.at(-1)?.[0]).toBe("/api/analytics");
		// The campaign cookie Allow stored is gone, and the control hides itself.
		expect(cookieIsSet()).toBe(false);
		expect(screen.queryByRole("button", { name: "Stop analytics" })).toBeNull();
	});

	it("clearing the choice from the privacy page also deletes the cookie", () => {
		act(() => setAnalyticsConsent("accepted"));
		document.cookie = `${REF_COOKIE}=readme; Path=/`;
		act(() => setAnalyticsConsent(null));
		expect(cookieIsSet()).toBe(false);
	});

	it("control: pressing Allow does not delete the cookie", () => {
		document.cookie = `${REF_COOKIE}=readme; Path=/`;
		act(() => setAnalyticsConsent("accepted"));
		expect(cookieIsSet()).toBe(true);
	});

	it("the footer keeps its other links", () => {
		render(<SiteFooter />);
		expect(screen.getByRole("link", { name: "Privacy" })).toBeTruthy();
	});
});
