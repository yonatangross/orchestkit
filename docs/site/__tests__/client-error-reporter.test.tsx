import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "@testing-library/react";

// The reporter holds module-scoped per-session state (sent counter + seen
// signatures). Each test re-imports the module after vi.resetModules() so that
// state is fresh, then drives the FETCH fallback path (sendBeacon removed) so we
// can read the JSON body synchronously.

async function load() {
	return import("@/components/client-error-reporter");
}

function lastBody(fetchMock: ReturnType<typeof vi.fn>): { project_id: string; events: Array<{ name: string; path: string; properties: Record<string, unknown> }> } {
	const call = fetchMock.mock.calls.at(-1);
	return JSON.parse((call?.[1] as RequestInit).body as string);
}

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

describe("client-error-reporter", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.resetModules();
		vi.stubEnv("NODE_ENV", "production");
		// Force the fetch fallback (inspectable string body) instead of sendBeacon(Blob).
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true });
		fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 202 })));
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		localStorage.removeItem("cookie-consent");
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("beacons an error as an {name:'error'} event to /api/analytics", async () => {
		const { reportClientError } = await load();
		reportClientError(new Error("boom"), { kind: "fetch", component: "Foo" });

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0][0]).toBe("/api/analytics");
		const body = lastBody(fetchMock);
		expect(body.project_id).toBe("orchestkit");
		expect(body.events[0].name).toBe("error");
		// No choice yet: the report carries a hash of the message for grouping, not the message.
		expect(body.events[0].properties.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(body.events[0].properties.kind).toBe("fetch");
		expect(body.events[0].properties.component).toBe("Foo");
	});

	it("deduplicates repeated error signatures within a session", async () => {
		const { reportClientError } = await load();
		const err = new Error("same");
		reportClientError(err);
		reportClientError(err);
		reportClientError(new Error("same")); // same message+stack-head signature
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("is a no-op in development", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const { reportClientError } = await load();
		reportClientError(new Error("dev-error"));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("fails open when the sink throws", async () => {
		vi.stubGlobal("fetch", vi.fn(() => {
			throw new Error("network down");
		}));
		const { reportClientError } = await load();
		expect(() => reportClientError(new Error("kaboom"))).not.toThrow();
	});

	it("caps beacons per session to protect the ingest", async () => {
		const { reportClientError } = await load();
		for (let i = 0; i < 40; i++) reportClientError(new Error(`distinct-${i}`));
		expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(25);
		expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
	});

	it("sends exactly 25 distinct errors then drops the 26th (per-session cap)", async () => {
		const { reportClientError } = await load();
		for (let i = 0; i < 25; i++) reportClientError(new Error(`distinct-${i}`));
		expect(fetchMock).toHaveBeenCalledTimes(25);

		// The 26th distinct error must be dropped — no 26th send.
		reportClientError(new Error("distinct-25"));
		expect(fetchMock).toHaveBeenCalledTimes(25);

		// Further distinct errors stay dropped for the rest of the session.
		reportClientError(new Error("distinct-26"));
		expect(fetchMock).toHaveBeenCalledTimes(25);
	});

	// An anonymous error report must not carry the page's Referer: fetch keepalive with referrerPolicy no-referrer,
	// never sendBeacon, in each of the four anonymous states.
	it.each(ANONYMOUS_STATES)("%s: reports with a keepalive fetch and no Referer, never sendBeacon", async (_name, state) => {
		applyState(state);
		const sendBeacon = vi.fn().mockReturnValue(true);
		Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });
		try {
			const { reportClientError } = await load();
			reportClientError(new Error("anonymous-path"));
			expect(sendBeacon).not.toHaveBeenCalled();
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
			expect(init.keepalive).toBe(true);
			expect(init.referrerPolicy).toBe("no-referrer");
		} finally {
			clearState();
		}
	});

	// Chromium puts the address of the page, query string included, in a stack frame of an inline script and in some
	// messages, so an error report copies the visitor's search into its body.
	const LEAKY_STACK = [
		"Error: inline failure at https://orchestkit.dev/docs?q=CURRENT&utm_source=news#F",
		"    at https://orchestkit.dev/docs?q=CURRENT&utm_source=news:12:5",
		"    at run (http://localhost:3000/_next/static/a.js?v=PRIVATE:3:4)",
		"    at https://orchestkit.dev/entry#SECTION:7:1",
	].join("\n");

	function leakyError(): Error {
		const err = new Error("inline failure at https://orchestkit.dev/docs?q=CURRENT#F");
		err.stack = LEAKY_STACK;
		return err;
	}

	// c9, #5716: an anonymous report sends no free text. The message is a hash, the name is an error type and the stack is
	// file:line frames, so an address in any of them (query, fragment, path) cannot leave.
	it.each(ANONYMOUS_STATES)("%s: the message is a hash and the stack is file:line frames, with no address", async (_name, state) => {
		applyState(state);
		try {
			const { reportClientError } = await load();
			reportClientError(leakyError());
			const body = lastBody(fetchMock);
			const props = body.events[0].properties as { message: string; stack: string };
			expect(JSON.stringify(body)).not.toMatch(/CURRENT|PRIVATE|SECTION|utm_source|#F|orchestkit\.dev|localhost/);
			expect(props.stack).toBe("a.js:3:4");
			expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
		} finally {
			clearState();
		}
	});

	// err.name is free text too: a custom error class or a thrown object can carry an address in it.
	it.each(ANONYMOUS_STATES)("%s: a name that is not a plain identifier becomes Error", async (_name, state) => {
		applyState(state);
		try {
			const { reportClientError } = await load();
			const err = new Error("boom");
			err.name = "Load /docs?q=sample#F";
			reportClientError(err);
			const events = lastBody(fetchMock).events;
			expect(JSON.stringify(events)).not.toMatch(/sample|#F|docs/);
			expect((events[0].properties as { name?: string }).name).toBe("Error");
		} finally {
			clearState();
		}
	});

	it("Allow: the name is sent as it is", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		try {
			const { reportClientError } = await load();
			const err = new Error("boom");
			err.name = "Load /docs?q=sample#F";
			// A stack of its own, so the name is not also found in the stack: the field itself is asserted.
			err.stack = "Error: boom";
			reportClientError(err);
			expect((lastBody(fetchMock).events[0].properties as { name?: string }).name).toBe("Load /docs?q=sample#F");
		} finally {
			clearState();
		}
	});

	// Allow sends the text as it is, cut to the limit: a long single token (no space in it) keeps its first 500, 500 and
	// 2000 characters. Clipping on a token boundary is for the text that is cleaned, not for the text that is not.
	it("Allow: a long single token keeps its first 500, 500 and 2000 characters", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		try {
			const { reportClientError } = await load();
			const err = new Error("m".repeat(2001));
			err.name = "n".repeat(2001);
			err.stack = "s".repeat(8001);
			reportClientError(err);
			const props = lastBody(fetchMock).events[0].properties as { message: string; name: string; stack: string };
			expect(props.message).toBe("m".repeat(500));
			expect(props.name).toBe("n".repeat(500));
			expect(props.stack).toBe("s".repeat(2000));
		} finally {
			clearState();
		}
	});

	it.each(ANONYMOUS_STATES)("%s: a 100000 character message is hashed in linear time", async (_name, state) => {
		applyState(state);
		try {
			const { reportClientError } = await load();
			const start = performance.now();
			reportClientError(new Error("=/".repeat(50000)));
			expect(performance.now() - start).toBeLessThan(150);
			const message = (lastBody(fetchMock).events[0].properties as { message: string }).message;
			expect(message).toMatch(/^msg:[0-9a-f]{8}$/);
		} finally {
			clearState();
		}
	});

	it("accepted: the message and the stack are sent as they are", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		const sendBeacon = vi.fn().mockReturnValue(true);
		Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });
		const { reportClientError } = await load();
		reportClientError(leakyError());
		const text = await (sendBeacon.mock.calls[0][1] as Blob).text();
		expect(text).toContain("CURRENT");
		expect(text).toContain("PRIVATE");
	});

	it("uses sendBeacon instead of fetch when navigator.sendBeacon is available", async () => {
		// Allow: exactly as before this change, sendBeacon where there is one.
		localStorage.setItem("cookie-consent", "accepted");
		const sendBeacon = vi.fn().mockReturnValue(true);
		Object.defineProperty(navigator, "sendBeacon", {
			value: sendBeacon,
			configurable: true,
		});
		const { reportClientError } = await load();
		reportClientError(new Error("beacon-path"));

		expect(sendBeacon).toHaveBeenCalledTimes(1);
		expect(fetchMock).not.toHaveBeenCalled();
		const [endpoint, blob] = sendBeacon.mock.calls[0] as [string, Blob];
		expect(endpoint).toBe("/api/analytics?consent=1");
		expect(blob).toBeInstanceOf(Blob);
		expect(blob.type).toBe("application/json");
	});

	it("falls back to keepalive fetch when navigator.sendBeacon is absent", async () => {
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true });
		const { reportClientError } = await load();
		reportClientError(new Error("fetch-fallback-path"));

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [endpoint, init] = fetchMock.mock.calls[0] as [
			string,
			RequestInit & { keepalive?: boolean },
		];
		expect(endpoint).toBe("/api/analytics");
		expect(init.method).toBe("POST");
		expect(init.keepalive).toBe(true);
	});

	it("emits a payload shaped with project_id 'orchestkit' and event name <= 50 chars", async () => {
		const { reportClientError } = await load();
		reportClientError(new Error("shape-check"));

		const body = lastBody(fetchMock);
		expect(body.project_id).toBe("orchestkit");
		expect(body.events[0].name).toBe("error");
		expect(body.events[0].name.length).toBeLessThanOrEqual(50);
	});

	it("ClientErrorReporter beacons uncaught window error events", async () => {
		const { ClientErrorReporter } = await load();
		render(<ClientErrorReporter />);
		window.dispatchEvent(new ErrorEvent("error", { error: new Error("uncaught"), message: "uncaught" }));
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(lastBody(fetchMock).events[0].properties.kind).toBe("onerror");
	});

	it("ClientErrorReporter beacons unhandled promise rejections", async () => {
		const { ClientErrorReporter } = await load();
		render(<ClientErrorReporter />);
		// happy-dom has no PromiseRejectionEvent constructor — build a plain Event
		// and attach `reason`, matching the shape the reporter reads (e.reason).
		const rejectionEvent = Object.assign(new Event("unhandledrejection"), {
			reason: new Error("rejected"),
		});
		window.dispatchEvent(rejectionEvent);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(lastBody(fetchMock).events[0].properties.kind).toBe("unhandledrejection");
	});
});

describe("referrerOrigin", () => {
	it("keeps the origin and drops path, query and fragment", async () => {
		const { referrerOrigin } = await load();
		expect(referrerOrigin("https://example.com/private/page?token=abc#frag")).toBe("https://example.com");
		expect(referrerOrigin("http://localhost:3000/a?b=1")).toBe("http://localhost:3000");
	});

	it("is empty for no referrer, a non-URL or an opaque origin", async () => {
		const { referrerOrigin } = await load();
		expect(referrerOrigin("")).toBe("");
		expect(referrerOrigin("not a url")).toBe("");
		expect(referrerOrigin("about:blank")).toBe("");
	});

	it("an error report carries the origin only, with its message and stack", async () => {
		vi.resetModules();
		vi.stubEnv("NODE_ENV", "production");
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true });
		Object.defineProperty(document, "referrer", {
			value: "https://example.com/search?q=secret",
			configurable: true,
		});
		const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 202 })));
		vi.stubGlobal("fetch", fetchMock);
		const { reportClientError } = await load();
		reportClientError(new Error("boom"), { kind: "fetch" });
		const body = JSON.parse((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body as string);
		expect(body.events[0].referrer).toBe("https://example.com");
		expect(body.events[0].properties.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(JSON.stringify(body)).not.toContain("secret");
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});
});
