// The page-view tracker used to come from @yonatan-hq/analytics (HQAnalytics), which copies document.referrer into its
// body and always sends with sendBeacon. The site's own tracker has the same shape (pathname only, batched, flushed
// on pagehide) and sends through the one anonymous transport, with a referrer that carries no query string and no
// fragment unless the visitor allowed analytics.

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/docs" }));

import { PageViewTracker } from "@/components/page-view-tracker";

const ANONYMOUS_STATES = [
	["no choice yet", { choice: null, signal: null }],
	["Decline", { choice: "declined", signal: null }],
	["Allow with Do Not Track", { choice: "accepted", signal: "dnt" }],
	["Allow with Global Privacy Control", { choice: "accepted", signal: "gpc" }],
] as const;

function applyState(state: { choice: "accepted" | "declined" | null; signal: "dnt" | "gpc" | null }) {
	if (state.choice) localStorage.setItem("cookie-consent", state.choice);
	else localStorage.removeItem("cookie-consent");
	Object.defineProperty(navigator, "doNotTrack", { value: state.signal === "dnt" ? "1" : undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: state.signal === "gpc" ? true : undefined, configurable: true });
}
function clearState() {
	localStorage.removeItem("cookie-consent");
	Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
}

const REFERRER = "https://from.test/entry?q=PREVIOUS&utm_campaign=news#frag";

let sendBeacon: ReturnType<typeof vi.fn>;
let fetched: ReturnType<typeof vi.fn>;

function setReferrer(value: string) {
	Object.defineProperty(document, "referrer", { value, configurable: true });
}

/** Flush the queue the way a visitor leaving the page does. */
function leave() {
	window.dispatchEvent(new Event("pagehide"));
}

async function sentEvent(): Promise<{ name: string; path: string; referrer: string }> {
	const raw = sendBeacon.mock.calls.length > 0 ? await (sendBeacon.mock.calls[0][1] as Blob).text() : String((fetched.mock.calls[0] as unknown as [string, RequestInit])[1].body);
	return JSON.parse(raw).events[0];
}

describe("PageViewTracker", () => {
	beforeEach(() => {
		sendBeacon = vi.fn(() => true);
		Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true, writable: true });
		fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		vi.stubGlobal("fetch", fetched);
		setReferrer(REFERRER);
	});
	afterEach(() => {
		cleanup();
		clearState();
		setReferrer("");
		vi.unstubAllGlobals();
	});

	it.each(ANONYMOUS_STATES)("%s: a keepalive fetch with no Referer, a referrer without query or fragment", async (_name, state) => {
		applyState(state);
		render(<PageViewTracker projectId="orchestkit" />);
		leave();
		expect(sendBeacon).not.toHaveBeenCalled();
		expect(fetched).toHaveBeenCalledTimes(1);
		const init = (fetched.mock.calls[0] as unknown as [string, RequestInit])[1];
		expect(init.keepalive).toBe(true);
		expect(init.referrerPolicy).toBe("no-referrer");
		expect(fetched.mock.calls[0][0]).toBe("/api/analytics");
		const event = await sentEvent();
		expect(event).toMatchObject({ name: "page_view", path: "/docs", referrer: "https://from.test/entry" });
		expect(JSON.stringify(event)).not.toContain("PREVIOUS");
		expect(JSON.stringify(event)).not.toContain("utm_campaign");
	});

	it("accepted: sendBeacon to the same endpoint, with no consent flag, and the referrer exactly as the package sent it", async () => {
		applyState({ choice: "accepted", signal: null });
		render(<PageViewTracker projectId="orchestkit" />);
		leave();
		expect(fetched).not.toHaveBeenCalled();
		expect(sendBeacon).toHaveBeenCalledTimes(1);
		// The package always posted to /api/analytics. A consent flag would make the server keep the IP hash, the user
		// agent and the country and the referrer's query for a page view that never had them.
		expect(sendBeacon.mock.calls[0][0]).toBe("/api/analytics");
		expect(await sentEvent()).toMatchObject({ name: "page_view", path: "/docs", referrer: REFERRER });
	});

	// The referrer is queued while the visitor has allowed analytics. If they Decline before the page is left, the flush
	// is anonymous and the queued entry must not carry the previous page's query string.
	it("an entry queued while allowed is cut when the flush happens after Decline", async () => {
		applyState({ choice: "accepted", signal: null });
		render(<PageViewTracker projectId="orchestkit" />);
		applyState({ choice: "declined", signal: null });
		leave();
		expect(sendBeacon).not.toHaveBeenCalled();
		expect(fetched).toHaveBeenCalledTimes(1);
		const event = await sentEvent();
		expect(event.referrer).toBe("https://from.test/entry");
		expect(JSON.stringify(event)).not.toContain("PREVIOUS");
	});

	it("an entry queued while allowed is cut when Do Not Track comes on before the flush", async () => {
		applyState({ choice: "accepted", signal: null });
		render(<PageViewTracker projectId="orchestkit" />);
		applyState({ choice: "accepted", signal: "dnt" });
		leave();
		expect(JSON.stringify(await sentEvent())).not.toContain("PREVIOUS");
	});

	it("sends one batch with the project id, and nothing when the queue is empty", async () => {
		applyState({ choice: "accepted", signal: null });
		render(<PageViewTracker projectId="orchestkit" />);
		leave();
		leave();
		expect(sendBeacon).toHaveBeenCalledTimes(1);
		const body = JSON.parse(await (sendBeacon.mock.calls[0][1] as Blob).text());
		expect(body.project_id).toBe("orchestkit");
		expect(body.events).toHaveLength(1);
	});
});
