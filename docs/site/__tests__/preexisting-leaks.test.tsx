// The four leaks of issue 5716, found by the Codex delta check of 3f23d901 and reproduced on origin/main as well:
//  1. cookieless PostHog page_not_found carried path and $pathname with an e-mail address;
//  2. a percent-encoded e-mail address (me%40example.test) in a path passed the anonymous cleaning;
//  3. a same-origin document.referrer put an e-mail address in the page-view body before the gate cleaned it;
//  4. a header-only Do Not Track or Sec-GPC signal left the query in message, stack and name at the gate.
// Anonymous means no choice, Decline, Do Not Track or Global Privacy Control. Every assertion reads the exact string of
// the field, at the place where it leaves the browser or reaches the handler.

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/people/me%40example.test" }));

let capturedHandler: ((metric: unknown) => void) | null = null;
vi.mock("next/web-vitals", () => ({
	useReportWebVitals: (fn: (metric: unknown) => void) => {
		capturedHandler = fn;
	},
}));

import { PageViewTracker } from "@/components/page-view-tracker";
import { WebVitalsReporter } from "@/components/web-vitals-reporter";
import { anonymousMessageHash, anonymousPath, stripAddressDetails, withConsentGate } from "@/lib/analytics-consent-gate";
import { anonymousPostHogEvent } from "@/lib/posthog-anonymous";

const ANONYMOUS_STATES = [
	["no choice yet", { choice: null, signal: null }],
	["Decline", { choice: "declined", signal: null }],
	["Allow with Do Not Track", { choice: "accepted", signal: "dnt" }],
	["Allow with Global Privacy Control", { choice: "accepted", signal: "gpc" }],
] as const;

type State = { choice: "accepted" | "declined" | null; signal: "dnt" | "gpc" | null };

function applyState(state: State) {
	if (state.choice) localStorage.setItem("cookie-consent", state.choice);
	else localStorage.removeItem("cookie-consent");
	Object.defineProperty(navigator, "doNotTrack", { value: state.signal === "dnt" ? "1" : undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: state.signal === "gpc" ? true : undefined, configurable: true });
}

let sendBeacon: ReturnType<typeof vi.fn>;
let fetched: ReturnType<typeof vi.fn>;

async function wire(): Promise<{ events: { path: string; referrer: string; properties: Record<string, unknown> }[] }> {
	const raw =
		sendBeacon.mock.calls.length > 0
			? await (sendBeacon.mock.calls[0][1] as Blob).text()
			: String((fetched.mock.calls[0] as unknown as [string, RequestInit])[1].body);
	return JSON.parse(raw);
}

/** What the analytics handler receives for a body, with the given headers on the request (the way the route serves it). */
type Seen = { events: { name: string; path: string; referrer: string; properties: Record<string, unknown> }[] };

async function handlerSees(body: unknown, headers: Record<string, string> = {}, url = "https://orchestkit.dev/api/analytics") {
	let seen: Seen | null = null;
	const handler = async (req: Request) => {
		seen = JSON.parse(await req.text());
		return new Response(null, { status: 204 });
	};
	const req = {
		url,
		method: "POST",
		headers: {
			get: (n: string) => headers[n.toLowerCase()] ?? null,
			forEach: (cb: (v: string, k: string) => void) => Object.entries(headers).forEach(([k, v]) => cb(v, k)),
		},
		text: async () => JSON.stringify(body),
		clone() {
			return this;
		},
	} as unknown as Request;
	await withConsentGate(handler)(req);
	if (!seen) throw new Error("the handler was not reached");
	return seen as Seen;
}

async function report(error: Error): Promise<void> {
	vi.resetModules();
	const { reportClientError } = await import("@/components/client-error-reporter");
	reportClientError(error);
}

beforeEach(() => {
	vi.stubEnv("NODE_ENV", "production");
	sendBeacon = vi.fn(() => true);
	Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true, writable: true });
	fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
	vi.stubGlobal("fetch", fetched);
	window.sessionStorage.clear();
	vi.spyOn(Math, "random").mockReturnValue(0);
	Object.defineProperty(window, "location", {
		value: { ...window.location, pathname: "/people/me%40example.test" },
		configurable: true,
		writable: true,
	});
	Object.defineProperty(document, "referrer", { value: "", configurable: true });
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("leak 1: the cookieless PostHog event carries no user name in its path fields", () => {
	it("page_not_found: path and $pathname lose the user name, $current_url as before", () => {
		const out = anonymousPostHogEvent({
			event: "page_not_found",
			properties: { path: "/people/me@example.test", $pathname: "/people/me@example.test", $current_url: "https://orchestkit.dev/people/me@example.test", $host: "orchestkit.dev" },
		});
		expect(out.properties).toEqual({
			path: "/people/example.test",
			$pathname: "/people/example.test",
			$current_url: "https://orchestkit.dev/people/example.test",
			$host: "orchestkit.dev",
		});
	});

	it.each([
		["an encoded user name", { $pathname: "/people/me%40example.test" }, { $pathname: "/people/example.test" }],
		["the session-entry copy is dropped", { $session_entry_pathname: "/people/me@example.test?q=1" }, {}],
		["the initial copy is dropped", { $initial_pathname: "/people/me@example.test#f" }, {}],
		// Codex on a764569c, MUST 1 and 2: the URL properties go through the same path cleaner, and double encoding too.
		["an encoded user name in $current_url", { $current_url: "https://orchestkit.dev/people/me%40Example.test?q=1#f" }, { $current_url: "https://orchestkit.dev/people/Example.test" }],
		["an encoded user name in $referrer", { $referrer: "https://review.test/people/me%40Example.test" }, { $referrer: "https://review.test/people/Example.test" }],
		["a double-encoded user name in $current_url", { $current_url: "https://orchestkit.dev/people/me%2540Example.test" }, { $current_url: "https://orchestkit.dev/people/Example.test" }],
		["a double-encoded user name in $pathname", { $pathname: "/people/me%2540Example.test" }, { $pathname: "/people/Example.test" }],
		["the session-entry URL is dropped", { $session_entry_url: "https://orchestkit.dev/people/me%40Example.test?q=1" }, {}],
		["the control: a plain URL loses only its query", { $current_url: "https://orchestkit.dev/docs?q=1" }, { $current_url: "https://orchestkit.dev/docs" }],
		["the control: a path with no user name", { $pathname: "/docs/skills" }, { $pathname: "/docs/skills" }],
		["the control: a host is not a path", { $host: "me@example.test" }, { $host: "me@example.test" }],
	])("%s", (_name, properties, expected) => {
		expect(anonymousPostHogEvent({ event: "x", properties }).properties).toEqual(expected);
	});
});

describe("leak 2: an encoded user name in a path", () => {
	it.each([
		["a literal @", "/people/me@example.test", "/people/example.test"],
		["an encoded @", "/people/me%40example.test", "/people/example.test"],
		["a lower-case hex digit pair is the same", "/people/me%40Example.test", "/people/Example.test"],
		["an encoded @ in an earlier segment", "/u/me%40example.test/profile", "/u/example.test/profile"],
		["a password too", "/a/demo%3Asample%40example.test/b", "/a/example.test/b"],
		// Opus on a764569c, SHOULD 2: an encoded user name that was encoded more than once (link wrappers, redirect chains).
		["a double-encoded @", "/people/me%2540example.test", "/people/example.test"],
		["a triple-encoded @", "/people/me%252540example.test", "/people/example.test"],
		["a double-encoded @ in an earlier segment", "/u/me%2540example.test/profile", "/u/example.test/profile"],
		["the control: an encoded percent sign that hides no @", "/docs/100%2525", "/docs/100%2525"],
		// Opus on 52c148d8, SHOULD 1: a malformed escape elsewhere in the segment does not switch the cleaner off.
		["a stray percent sign after the e-mail: cut at the first %", "/people/me%40example.test%", "/people/me"],
		["a malformed escape after the e-mail: cut at the first %", "/people/me%40example.test%zz", "/people/me"],
		["a truncated UTF-8 escape after the e-mail: cut at the first %", "/people/me%40example.test%E0%A4", "/people/me"],
		["an encoded @ in the same run as a truncated escape: cut at the first %", "/people/me%40%E0%A4example.test", "/people/me"],
		// Codex on 52c148d8, MUST 2: what stays after the user name must not turn into a query, a fragment or a slash.
		["an encoded question mark after the e-mail", "/u/me%40Example.test%3Ftoken%3Dfixture", "/u/Example.test%3Ftoken=fixture"],
		["an encoded number sign after the e-mail", "/u/me%40Example.test%23frag", "/u/Example.test%23frag"],
		["an encoded slash after the e-mail", "/u/me%40a%2Fb", "/u/a%2Fb"],
		["a double-encoded question mark after the e-mail", "/u/me%2540Example.test%253Ftoken", "/u/Example.test%3Ftoken"],
		["a malformed escape before a double-encoded e-mail: cut at the first %", "/people/%zzme%2540example.test", "/people/"],
		// Opus NIT: the fullwidth and the small commercial at sign, literal and encoded, are read as an at sign.
		["a fullwidth at sign", "/people/me\uFF20example.test", "/people/example.test"],
		["a small commercial at sign", "/people/me\uFE6Bexample.test", "/people/example.test"],
		["an encoded fullwidth at sign", "/people/me%EF%BC%A0example.test", "/people/example.test"],
		["an encoded small commercial at sign", "/people/me%EF%B9%ABexample.test", "/people/example.test"],
		["the control: a non-ASCII path with no at sign", "/docs/%E2%9C%93-done", "/docs/%E2%9C%93-done"],
		["the control: a path with no user name", "/docs/skills/tavily-search", "/docs/skills/tavily-search"],
		["the control: an encoded space is kept", "/docs/a%20b", "/docs/a%20b"],
		["a malformed escape: the segment is cut at its first %", "/docs/100%", "/docs/100"],
	])("anonymousPath: %s", (_name, input, expected) => {
		expect(anonymousPath(input)).toBe(expected);
	});

	it.each(ANONYMOUS_STATES)("%s: the handler gets the path without the user name", async (_name, state) => {
		applyState(state);
		const seen = await handlerSees({ project_id: "orchestkit", events: [{ name: "error", path: "/people/me%40example.test", referrer: "", properties: {} }] });
		expect(seen.events[0].path).toBe("/people/example.test");
	});

	it.each(ANONYMOUS_STATES)("%s: an error report, a page view and a web vital leave the browser with the path cut", async (_name, state) => {
		applyState(state);
		await report(new Error("boom"));
		expect((await wire()).events[0].path).toBe("/people/example.test");
		sendBeacon.mockClear();
		fetched.mockClear();
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		expect((await wire()).events[0].path).toBe("/people/example.test");
		cleanup();
		sendBeacon.mockClear();
		fetched.mockClear();
		render(<WebVitalsReporter />);
		capturedHandler?.({ name: "LCP", value: 1, rating: "good", id: "v1", navigationType: "navigate" });
		Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
		document.dispatchEvent(new Event("visibilitychange"));
		expect((await wire()).events[0].path).toBe("/people/example.test");
	});

	it("Allow: the path is sent as it is", async () => {
		applyState({ choice: "accepted", signal: null });
		await report(new Error("boom"));
		expect((await wire()).events[0].path).toBe("/people/me%40example.test");
	});
});

describe("leak 3: the referrer of a page view is cut before it leaves the browser", () => {
	const REFERRER = "https://review.test/people/me@example.test?q=test#frag";

	it.each(ANONYMOUS_STATES)("%s: the page view body carries the referrer without user name, query and fragment", async (_name, state) => {
		applyState(state);
		Object.defineProperty(document, "referrer", { value: REFERRER, configurable: true });
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		expect((await wire()).events[0].referrer).toBe("https://review.test/people/example.test");
	});

	it("an encoded user name in the referrer", async () => {
		applyState({ choice: null, signal: null });
		Object.defineProperty(document, "referrer", { value: "https://review.test/people/me%40example.test", configurable: true });
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		expect((await wire()).events[0].referrer).toBe("https://review.test/people/example.test");
	});

	it("an entry queued while Allow was on is cut at the flush after a Decline", async () => {
		applyState({ choice: "accepted", signal: null });
		Object.defineProperty(document, "referrer", { value: REFERRER, configurable: true });
		render(<PageViewTracker />);
		applyState({ choice: "declined", signal: null });
		window.dispatchEvent(new Event("pagehide"));
		expect((await wire()).events[0].referrer).toBe("https://review.test/people/example.test");
	});

	it("the control: a referrer with no path is kept as its origin", async () => {
		applyState({ choice: null, signal: null });
		Object.defineProperty(document, "referrer", { value: "https://from.test/", configurable: true });
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		expect((await wire()).events[0].referrer).toBe("https://from.test/");
	});

	it("Allow: the referrer is sent as the browser gives it", async () => {
		applyState({ choice: "accepted", signal: null });
		Object.defineProperty(document, "referrer", { value: REFERRER, configurable: true });
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		expect((await wire()).events[0].referrer).toBe(REFERRER);
	});
});

describe("leak 4: a header-only privacy signal cleans the error text at the gate", () => {
	const BODY = {
		project_id: "orchestkit",
		events: [
			{
				name: "error",
				path: "/docs",
				referrer: "",
				properties: { message: "x /docs?q=fixture", stack: "at https://orchestkit.dev/docs?q=fixture:1:2", name: "Load /docs?q=fixture", kind: "boundary" },
			},
		],
	};

	it.each([["dnt"], ["sec-gpc"]])("%s: 1 with ?consent=1 gives the handler the text without query or fragment", async (header) => {
		const seen = await handlerSees(BODY, { [header]: "1" }, "https://orchestkit.dev/api/analytics?consent=1");
		expect(seen.events[0].properties).toEqual({ message: anonymousMessageHash("x /docs?q=fixture"), stack: "", name: "Error", kind: "boundary" });
	});

	it("an anonymous request with no consent flag is cleaned the same way", async () => {
		const seen = await handlerSees(BODY);
		expect(seen.events[0].properties).toMatchObject({ message: anonymousMessageHash("x /docs?q=fixture"), name: "Error" });
	});

	it("the event's own name is not text of the error", async () => {
		const seen = await handlerSees(BODY, { dnt: "1" }, "https://orchestkit.dev/api/analytics?consent=1");
		expect(seen.events[0].name).toBe("error");
	});

	it("the control: a consented request reaches the handler untouched", async () => {
		const seen = await handlerSees(BODY, {}, "https://orchestkit.dev/api/analytics?consent=1");
		expect(seen.events[0].properties).toEqual(BODY.events[0].properties);
	});
});

// Opus on 52c148d8, MUST 2: the error text (message, stack) is cleaned like the path field is: an e-mail address written
// %40 or %2540 inside a stack frame or a message is removed, in the browser and at the gate.
describe("an encoded e-mail address in anonymous error text", () => {
	it.each([
		["a stack frame with an encoded e-mail", "at https://orchestkit.dev/people/me%40example.test:12:5", "at https://orchestkit.dev/people/example.test:12:5"],
		["a message with a double-encoded e-mail", "Failed to load /people/me%2540example.test", "Failed to load /people/example.test"],
		["a literal e-mail in a stack frame (as before)", "at https://orchestkit.dev/people/me@example.test:12:5", "at https://orchestkit.dev/people/example.test:12:5"],
		["a fullwidth at sign in a message", "Failed to load /people/me\uFF20example.test", "Failed to load /people/example.test"],
		["a malformed escape after the e-mail: cut at the first %", "at /people/me%40example.test%zz:1:2", "at /people/me"],
		["a message with an encoded e-mail", "a /people/me%40Example.test", "a /people/Example.test"],
		["the control: a percent sign that hides no e-mail", "took 100%25 of the time", "took 100%25 of the time"],
		["the control: a plain stack frame", "at https://orchestkit.dev/docs:12:5", "at https://orchestkit.dev/docs:12:5"],
	])("%s", (_name, input, expected) => {
		expect(stripAddressDetails(input)).toBe(expected);
	});

	it("the gate sends no text of it for a header-only privacy signal", async () => {
		const body = { project_id: "orchestkit", events: [{ name: "error", path: "/docs", referrer: "", properties: { message: "Failed to load /people/me%2540example.test", stack: "at https://orchestkit.dev/people/me%40example.test:12:5", name: "Error" } }] };
		const seen = await handlerSees(body, { dnt: "1" }, "https://orchestkit.dev/api/analytics?consent=1");
		const props = seen.events[0].properties as { message: string; stack: string; name: string };
		expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(props.stack).toBe("");
		expect(props.name).toBe("Error");
		expect(JSON.stringify(seen)).not.toMatch(/example\.test|people/);
	});
});

describe("an encoded e-mail address in message, name and stack of an anonymous error report", () => {
	it.each(ANONYMOUS_STATES)("%s: the report carries none of it", async (_name, state) => {
		applyState(state);
		const err = new Error("a /people/me%40Example.test");
		err.name = "b /people/me%2540Example.test";
		err.stack = "c at https://orchestkit.dev/people/me%40Example.test:12:5";
		await report(err);
		const props = (await wire()).events[0].properties as { message: string; name: string; stack: string };
		// No free text leaves an anonymous report: a hash, an error type and file:line frames.
		expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(props.name).toBe("Error");
		expect(props.stack).toBe("");
		expect(JSON.stringify(props)).not.toMatch(/Example|people/);
	});

	it("Allow: the text is sent as it is", async () => {
		applyState({ choice: "accepted", signal: null });
		await report(new Error("a /people/me%40Example.test"));
		expect((await wire()).events[0].properties).toMatchObject({ message: "a /people/me%40Example.test" });
	});
});
