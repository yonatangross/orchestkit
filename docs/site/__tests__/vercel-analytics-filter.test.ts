// Vercel Analytics and Speed Insights add the referrer (r=) themselves and the browser sends the page's Referer
// with their request, so beforeSend cannot clean either: for a visitor who has not allowed analytics the event is
// dropped if any address carries a user name in the path, a query string or a fragment.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vercelBeforeSend } from "@/lib/vercel-analytics-filter";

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

function setPage(href: string) {
	const url = new URL(href);
	Object.defineProperty(window, "location", {
		value: { ...window.location, href, pathname: url.pathname, search: url.search, hash: url.hash },
		configurable: true,
		writable: true,
	});
}
function setReferrer(value: string) {
	Object.defineProperty(document, "referrer", { value, configurable: true });
}

const CLEAN = "https://orchestkit.dev/docs";

describe("vercelBeforeSend", () => {
	beforeEach(() => {
		setPage(CLEAN);
		setReferrer("");
	});
	afterEach(() => {
		clearState();
		setReferrer("");
	});

	describe.each(ANONYMOUS_STATES)("%s", (_name, state) => {
		beforeEach(() => applyState(state));

		describe.each(["pageview", "event", "vital"])("%s", (type) => {
			it.each(["@", "%40", "%2540", "%252525252540"])("drops a path with %s in the event URL", (at) => {
				expect(vercelBeforeSend({ type, url: `/people/me${at}example.test` })).toBeNull();
			});

			it("drops a clean event on a page with an address in its path", () => {
				setPage("https://orchestkit.dev/people/me%40example.test");
				expect(vercelBeforeSend({ type, url: CLEAN })).toBeNull();
			});

			it("drops a clean event with an address in the referring path", () => {
				setReferrer("https://from.test/people/me%2540example.test");
				expect(vercelBeforeSend({ type, url: CLEAN })).toBeNull();
			});

			it("sends a clean page with a clean referrer unchanged", () => {
				setReferrer("https://from.test/entry");
				const event = { type, url: CLEAN };
				expect(vercelBeforeSend(event)).toBe(event);
			});
		});

		it("drops a Speed Insights route with an address even when the URL is clean", () => {
			expect(vercelBeforeSend({ type: "vital", url: CLEAN, route: "/people/me%40example.test" })).toBeNull();
		});

		it.each([
			["a query string in the event address", { type: "pageview", url: `${CLEAN}?q=CURRENT` }, CLEAN, ""],
			["a fragment in the event address", { type: "pageview", url: `${CLEAN}#FRAG` }, CLEAN, ""],
			["a query string on the page itself", { type: "pageview", url: CLEAN }, `${CLEAN}?q=CURRENT`, ""],
			["a query string in the referrer", { type: "pageview", url: CLEAN }, CLEAN, "https://from.test/entry?q=PREVIOUS"],
			["a fragment in the referrer", { type: "pageview", url: CLEAN }, CLEAN, "https://from.test/entry#PREVIOUS"],
			["an empty query mark in the referrer", { type: "pageview", url: CLEAN }, CLEAN, "https://from.test/entry?"],
		])("drops the event for %s", (_what, event, page, referrer) => {
			setPage(page);
			setReferrer(referrer);
			expect(vercelBeforeSend(event)).toBeNull();
		});

		it("drops a Speed Insights vital for the same reasons", () => {
			setPage(`${CLEAN}?q=CURRENT`);
			expect(vercelBeforeSend({ type: "vital", url: `${CLEAN}?q=CURRENT`, route: "/docs" })).toBeNull();
		});
	});

	it.each(["/docs/react@19", "/docs/@scope/pkg@2"])("deliberately drops versioned package path %s without consent", (url) => {
		expect(vercelBeforeSend({ type: "pageview", url })).toBeNull();
	});

	it.each(["/docs/@scope/pkg", "/@name"])("keeps a leading at sign in %s without consent", (url) => {
		const event = { type: "pageview", url };
		expect(vercelBeforeSend(event)).toBe(event);
	});

	it("allowed: every event goes through unchanged, query and all", () => {
		applyState({ choice: "accepted", signal: null });
		setPage(`${CLEAN}/me%40example.test?q=CURRENT#FRAG`);
		setReferrer("https://from.test/entry?q=PREVIOUS");
		const event = { type: "pageview", url: `${CLEAN}?q=CURRENT#FRAG` };
		expect(vercelBeforeSend(event)).toBe(event);
	});
});
