// Codex round 7 on the token cut: (1) an error report clipped its text BEFORE removing credentials, so a clipped URL
// could keep part of a user name or password; (2) the raw pathname went out beside the cleaned message, so a path such
// as /people/me@example.test carried a whole e-mail address. Anonymous means no choice, Decline, Do Not Track or Global
// Privacy Control.

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/people/me@example.test" }));

let capturedHandler: ((metric: unknown) => void) | null = null;
vi.mock("next/web-vitals", () => ({
	useReportWebVitals: (fn: (metric: unknown) => void) => {
		capturedHandler = fn;
	},
}));

import { PageViewTracker } from "@/components/page-view-tracker";
import { WebVitalsReporter } from "@/components/web-vitals-reporter";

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

// The reporter keeps per-session state (a sent counter and the signatures it has seen): a fresh copy per test.
async function report(error: Error): Promise<void> {
	vi.resetModules();
	const { reportClientError } = await import("@/components/client-error-reporter");
	reportClientError(error);
}

let sendBeacon: ReturnType<typeof vi.fn>;
let fetched: ReturnType<typeof vi.fn>;

async function bodies(): Promise<string[]> {
	const out: string[] = [];
	for (const call of sendBeacon.mock.calls) out.push(await (call[1] as Blob).text());
	for (const call of fetched.mock.calls) out.push(String((call as unknown as [string, RequestInit])[1].body));
	return out;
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
		value: { ...window.location, pathname: "/people/me@example.test" },
		configurable: true,
		writable: true,
	});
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

describe("the path of an anonymous event carries no user name", () => {
	it.each(ANONYMOUS_STATES)("%s: an error report sends the path without me@", async (_name, state) => {
		applyState(state);
		await report(new Error("boom"));
		const text = (await bodies()).join("\n");
		expect(JSON.parse(text).events[0].path).toBe("/people/example.test");
		expect(text).not.toContain("me@");
	});

	it("Allow: the error report keeps the path as it is", async () => {
		applyState({ choice: "accepted", signal: null });
		await report(new Error("boom"));
		expect(JSON.parse((await bodies())[0]).events[0].path).toBe("/people/me@example.test");
	});

	it.each(ANONYMOUS_STATES)("%s: a web vital sends the path without me@", async (_name, state) => {
		applyState(state);
		render(<WebVitalsReporter />);
		capturedHandler?.({ name: "LCP", value: 1, rating: "good", id: "v1", navigationType: "navigate" });
		Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
		document.dispatchEvent(new Event("visibilitychange"));
		const text = (await bodies()).join("\n");
		expect(JSON.parse(text).events[0].path).toBe("/people/example.test");
		expect(text).not.toContain("me@");
	});

	it.each(ANONYMOUS_STATES)("%s: a page view sends the path without me@", async (_name, state) => {
		applyState(state);
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		const text = (await bodies()).join("\n");
		expect(JSON.parse(text).events[0].path).toBe("/people/example.test");
		expect(text).not.toContain("me@");
	});

	it("Allow: the page view keeps the path as it is", async () => {
		applyState({ choice: "accepted", signal: null });
		render(<PageViewTracker />);
		window.dispatchEvent(new Event("pagehide"));
		expect(JSON.parse((await bodies())[0]).events[0].path).toBe("/people/me@example.test");
	});
});

// Codex round 9 (3f23d901 against ede231d7): looking at 100000 characters of an anonymous error text, instead of four times
// the limit, let a credential at the far end of a text with a long first token reach the body. The first token is one
// long query string that shrinks to "/docs" when cut, so what stands after it was no longer clipped away.
describe("an anonymous error text is not scanned further than four times its limit", () => {
	const TAIL = " Authorization: Bearer review_fixture";
	const LONG = `/docs?q=${"a".repeat(8100)}${TAIL}`;

	it.each(ANONYMOUS_STATES)("%s: a credential after 8100 characters is not sent in message, name or stack", async (_name, state) => {
		applyState(state);
		const err = new Error(LONG);
		err.name = LONG;
		err.stack = LONG;
		await report(err);
		const props = JSON.parse((await bodies())[0]).events[0].properties as { message: string; name: string; stack: string };
		expect(props.message).not.toMatch(/Bearer|review_fixture/);
		expect(props.name).not.toMatch(/Bearer|review_fixture/);
		expect(props.stack).not.toMatch(/Bearer|review_fixture/);
	});

	it("the control: a short anonymous message is a hash, not text", async () => {
		applyState({ choice: null, signal: null });
		await report(new Error(`/docs?q=${"a".repeat(100)} ok`));
		expect(JSON.parse((await bodies())[0]).events[0].properties.message).toMatch(/^msg:[0-9a-f]{8}$/);
	});

	it("Allow: the text is sent as it is, cut to the limit", async () => {
		applyState({ choice: "accepted", signal: null });
		await report(new Error(LONG));
		expect(JSON.parse((await bodies())[0]).events[0].properties.message).toBe(LONG.slice(0, 500));
	});
});

describe("an error report is cleaned before it is clipped", () => {
	// The reporter looks at four times its limit (2000 characters of a message or a name, 8000 of a stack), whole tokens
	// only, and keeps the limit after cleaning. A first token that is one long query string shrinks to a single letter
	// when it is cut, so a URL that stands across the 4x line then lands inside the kept text. A plain cut at the line
	// leaves "https://demo:sample" without its @, nothing is left to remove, and the start of the credentials survives.
	const shrink = (limit: number) => `a?${"b".repeat(limit - 22)} https://demo:sample@example.test/a`;

	it.each([
		["message", (text: string) => new Error(text), 2000],
		["name", (text: string) => Object.assign(new Error("x"), { name: text }), 2000],
	] as const)("a clipped credentialed URL in the %s keeps no part of the user name", async (_label, make, limit) => {
		applyState({ choice: null, signal: null });
		await report(make(shrink(limit)));
		expect((await bodies()).join("\n")).not.toMatch(/demo|sample/);
	});

	it("a clipped credentialed URL in the stack keeps no part of the user name", async () => {
		applyState({ choice: null, signal: null });
		const err = new Error("x");
		err.stack = shrink(8000);
		await report(err);
		expect((await bodies()).join("\n")).not.toMatch(/demo|sample/);
	});

	it("the control: a short message with credentials is a hash and carries none of the text", async () => {
		applyState({ choice: null, signal: null });
		await report(new Error("see https://demo:sample@example.test/a now"));
		const message = JSON.parse((await bodies())[0]).events[0].properties.message;
		expect(message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(message).not.toMatch(/demo|sample|example/);
	});

	it("the control: Allow sends the text as it is", async () => {
		applyState({ choice: "accepted", signal: null });
		await report(new Error("see https://demo:sample@example.test/a?q=1 now"));
		const message = JSON.parse((await bodies())[0]).events[0].properties.message;
		expect(message).toBe("see https://demo:sample@example.test/a?q=1 now");
	});
});
