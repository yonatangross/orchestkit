// Withdrawal and privacy signals at the last step before the network, and the cookie an earlier Allow left behind.
// Real-Chrome proof of the same behaviour is in the conductor notes (Playwright run against the fixture page).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_EVENT } from "@/lib/analytics-consent";

const KEY = "phc_withdrawal_test";
const COOKIE = "ph_phc_withdrawal_test_posthog";

let underlying: ReturnType<typeof vi.fn>;
let beacon: ReturnType<typeof vi.fn>;

function bootMock() {
	vi.doMock("posthog-js", () => {
		const ph = {
			config: {} as Record<string, unknown>,
			init: vi.fn(),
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

function putCookie(name: string) {
	document.cookie = `${name}=%7B%22distinct_id%22%3A%22d%22%7D; path=/`;
}
const hasCookie = (name: string) => document.cookie.split(";").some((c) => c.trim().startsWith(`${name}=`));

beforeEach(() => {
	vi.resetModules();
	localStorage.clear();
	for (const c of document.cookie.split(";")) document.cookie = `${c.split("=")[0].trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
	underlying = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
	beacon = vi.fn(() => true);
	vi.stubGlobal("fetch", underlying);
	Object.defineProperty(window, "fetch", { value: underlying, configurable: true, writable: true });
	Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true, writable: true });
	bootMock();
});
afterEach(async () => {
	const loader = await import("@/lib/posthog-loader");
	loader.stopPostHog();
	vi.doUnmock("posthog-js");
	vi.unstubAllGlobals();
	Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
	localStorage.clear();
});

async function startedWith(choice: "accepted" | "declined" | null, expectInit = choice === "accepted") {
	if (choice) localStorage.setItem("cookie-consent", choice);
	const { startPostHog } = await import("@/lib/posthog-loader");
	startPostHog(KEY, {});
	const ph = (await import("posthog-js")).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
	if (expectInit) await vi.waitFor(() => expect(ph.init).toHaveBeenCalled());
	else await new Promise((r) => setTimeout(r, 40));
	return ph;
}

function decline() {
	localStorage.setItem("cookie-consent", "declined");
	window.dispatchEvent(new Event(CONSENT_EVENT));
}

describe("ingest requests after a withdrawal", () => {
	it("before a Decline the SDK requests go through; after it they are dropped before the network", async () => {
		const ph = await startedWith("accepted");
		await window.fetch("/ingest/flags/?v=2", { method: "POST" });
		expect(underlying).toHaveBeenCalledTimes(1);
		expect(beacon).not.toHaveBeenCalled();
		navigator.sendBeacon("/ingest/e/", "x");
		expect(beacon).toHaveBeenCalledTimes(1);

		decline();
		await vi.waitFor(() => expect(ph.opt_out_capturing).toHaveBeenCalled());
		const res = await window.fetch("/ingest/flags/?v=2", { method: "POST", body: "{}" });
		expect(res.ok).toBe(true);
		expect(navigator.sendBeacon("/ingest/e/", "x")).toBe(true);
		expect(underlying).toHaveBeenCalledTimes(1);
		expect(beacon).toHaveBeenCalledTimes(1);
	});

	it("other requests are never touched, before or after a Decline", async () => {
		const ph = await startedWith("accepted");
		decline();
		await vi.waitFor(() => expect(ph.opt_out_capturing).toHaveBeenCalled());
		await window.fetch("/api/analytics", { method: "POST" });
		await window.fetch("https://orchestkit.dev/ingest-not/x");
		expect(underlying).toHaveBeenCalledTimes(2);
	});

	it("a client that is dropped after Allow is withdrawn does not send again when Allow is pressed later", async () => {
		const ph = await startedWith("accepted");
		decline();
		await vi.waitFor(() => expect(ph.opt_out_capturing).toHaveBeenCalled());
		await window.fetch("/ingest/e/", { method: "POST" });
		localStorage.setItem("cookie-consent", "accepted");
		window.dispatchEvent(new Event(CONSENT_EVENT));
		await vi.waitFor(() => expect(ph.opt_in_capturing).toHaveBeenCalled());
		await window.fetch("/ingest/e/", { method: "POST" });
		// Only the request made after the re-Allow reaches the network.
		expect(underlying).toHaveBeenCalledTimes(1);
	});
});

describe("the PostHog cookie of an earlier Allow", () => {
	it("a returning visitor with Do Not Track, Allow stored: deleted before anything starts", async () => {
		putCookie(COOKIE);
		putCookie("hq_ref");
		Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
		await startedWith("accepted", false);
		expect(hasCookie(COOKIE)).toBe(false);
		expect(hasCookie("hq_ref")).toBe(true);
	});

	it("a returning visitor with Global Privacy Control: deleted", async () => {
		putCookie(COOKIE);
		Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true });
		await startedWith("accepted", false);
		expect(hasCookie(COOKIE)).toBe(false);
	});

	it("a stored Decline: deleted", async () => {
		putCookie(COOKIE);
		await startedWith("declined");
		expect(hasCookie(COOKIE)).toBe(false);
	});

	it("a Decline after the client started: deleted at once", async () => {
		const ph = await startedWith("accepted");
		putCookie(COOKIE);
		decline();
		await vi.waitFor(() => expect(ph.opt_out_capturing).toHaveBeenCalled());
		expect(hasCookie(COOKIE)).toBe(false);
	});

	it("control: Allow with no signal keeps the cookie", async () => {
		putCookie(COOKIE);
		await startedWith("accepted");
		expect(hasCookie(COOKIE)).toBe(true);
	});
});
