// c9's decision on #5716 (re-cut of 52c148d8): an anonymous error report sends NO free text. It carries the error type
// (TypeError), a short hash of the message for grouping, and the stack frames as file:line with no query and no path
// values. Anonymous means no choice, Decline, Do Not Track or Global Privacy Control; a consented report is untouched.
// Also here: a path whose percent escapes do not decode is cut at its first % (decoding must never leave an e-mail
// address behind, and never create a query).

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anonymousErrorType, anonymousMessageHash, anonymousPath, anonymousStack, withConsentGate } from "@/lib/analytics-consent-gate";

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

const SECRET = "SECRET-fixture-value";
const STACK = [
	`TypeError: failed for me@example.test ${SECRET}`,
	`    at fn (https://orchestkit.dev/_next/static/chunks/app-1a2b.js?v=${SECRET}:12:5)`,
	`    at https://orchestkit.dev/people/me@example.test/page.js#${SECRET}:3:4`,
	`fn@https://orchestkit.dev/a/b.js:7:9`,
].join("\n");

describe("the three functions", () => {
	it.each([
		["TypeError", "TypeError"],
		["page_view", "page_view"],
		["Load /docs?q=fixture", "Error"],
		["me@example.test", "Error"],
		["", "Error"],
		["A".repeat(41), "Error"],
		["two words", "Error"],
	])("the error type of %j is %j", (name, expected) => {
		expect(anonymousErrorType(name)).toBe(expected);
	});

	it("a message becomes msg: and 8 hex digits, the same for the same text, with none of the text in it", () => {
		const hash = anonymousMessageHash(`failed for me@example.test ${SECRET}`);
		expect(hash).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(hash).toBe(anonymousMessageHash(`failed for me@example.test ${SECRET}`));
		expect(hash).not.toBe(anonymousMessageHash("another message"));
		expect(hash).not.toContain("example");
		expect(hash).not.toContain(SECRET);
	});

	it("the hash of a hash is the hash (the gate sees what the browser already cleaned)", () => {
		const once = anonymousMessageHash("boom");
		expect(anonymousMessageHash(once)).toBe(once);
	});

	it("a stack becomes file:line frames only, with no message line, no query, no path and no e-mail", () => {
		expect(anonymousStack(STACK)).toBe("app-1a2b.js:12\npage.js:3\nb.js:7");
	});

	it("a cleaned stack is cleaned to itself", () => {
		const once = anonymousStack(STACK);
		expect(anonymousStack(once)).toBe(once);
	});

	it.each([
		["a frame whose query holds a path", "at https://x.test/a/x.js?next=/team/b.js:1:2", "x.js:1"],
		["a frame with credentials", "at https://demo:sample@x.test/a/y.js:5:6", "y.js:5"],
		["a file name that holds an @", "at https://x.test/people/me@example.test:5:6", ""],
		["a frame with an encoded e-mail", "at https://x.test/people/me%40example.test:5:6", ""],
		["no frames at all", "just words", ""],
		["an empty stack", "", ""],
	])("%s", (_label, stack, expected) => {
		expect(anonymousStack(stack)).toBe(expected);
	});

	it("keeps at most 50 frames and runs in linear time on a long input", () => {
		const long = Array.from({ length: 5000 }, (_v, i) => `    at https://x.test/f${i}.js:${i}:1`).join("\n");
		const started = performance.now();
		const out = anonymousStack(long);
		expect(performance.now() - started).toBeLessThan(100);
		expect(out.split("\n")).toHaveLength(50);
		const wide = `${"a".repeat(100000)} ?${"b".repeat(100000)}`;
		const t2 = performance.now();
		anonymousStack(wide);
		anonymousMessageHash(wide);
		expect(performance.now() - t2).toBeLessThan(100);
	});
});

describe("anonymousPath: a decode failure cuts the segment at its first %", () => {
	it.each([
		["a trailing percent after an encoded e-mail", "/people/me%40example.test%", "/people/me"],
		["a bad escape after an encoded e-mail", "/people/me%40example.test%zz", "/people/me"],
		["a truncated UTF-8 sequence", "/people/me%40%E0%A4example.test", "/people/me"],
		["a bad escape before the e-mail", "/people/%zzme%40example.test", "/people/"],
		["a decoded query mark never makes a query", "/people/me%40example.test%3Ftoken%3Dfixture", "/people/example.test%3Ftoken=fixture"],
		["the control: a good escape and an e-mail", "/people/me%40example.test", "/people/example.test"],
		["the control: a plain encoded space", "/docs/a%20b", "/docs/a%20b"],
		["the control: a lone alias", "/@scope/pkg", "/@scope/pkg"],
	])("%s", (_label, path, expected) => {
		expect(anonymousPath(path)).toBe(expected);
	});
});

describe("the gate", () => {
	const BODY = {
		project_id: "orchestkit",
		events: [{ name: "error", path: "/docs", referrer: "", properties: { message: `failed ${SECRET}`, stack: STACK, name: "TypeError", kind: "boundary" } }],
	};

	// A hand-made request: the DOM test environment drops Do Not Track and Sec-GPC from a real Request.
	async function handlerSees(headers: Record<string, string>, url: string) {
		let seen: unknown;
		const handler = async (request: Request) => {
			seen = JSON.parse(await request.text());
			return new Response(null, { status: 202 });
		};
		const request = {
			url,
			method: "POST",
			headers: {
				get: (n: string) => headers[n.toLowerCase()] ?? null,
				forEach: (cb: (v: string, k: string) => void) => Object.entries(headers).forEach(([k, v]) => cb(v, k)),
			},
			text: async () => JSON.stringify(BODY),
			clone() {
				return this;
			},
		} as unknown as Request;
		await withConsentGate(handler)(request);
		return seen as typeof BODY;
	}

	it.each([
		["no consent flag", {}, "https://orchestkit.dev/api/analytics"],
		["DNT with the consent flag", { dnt: "1" }, "https://orchestkit.dev/api/analytics?consent=1"],
		["Sec-GPC with the consent flag", { "sec-gpc": "1" }, "https://orchestkit.dev/api/analytics?consent=1"],
	])("%s: the handler gets the type, a hash and file:line frames", async (_label, headers, url) => {
		const seen = await handlerSees(headers, url);
		const props = seen.events[0].properties;
		expect(props.name).toBe("TypeError");
		expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(props.stack).toBe("app-1a2b.js:12\npage.js:3\nb.js:7");
		expect(props.kind).toBe("boundary");
		expect(JSON.stringify(seen)).not.toContain(SECRET);
		expect(JSON.stringify(seen)).not.toContain("example.test");
	});

	it("the event's own name is not touched", async () => {
		const seen = await handlerSees({}, "https://orchestkit.dev/api/analytics");
		expect(seen.events[0].name).toBe("error");
	});

	it("the control: a consented request reaches the handler untouched", async () => {
		const seen = await handlerSees({}, "https://orchestkit.dev/api/analytics?consent=1");
		expect(seen.events[0].properties).toEqual(BODY.events[0].properties);
	});
});

describe("the reporter", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.resetModules();
		vi.stubEnv("NODE_ENV", "production");
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true });
		fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 202 })));
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		cleanup();
		localStorage.removeItem("cookie-consent");
		Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
		Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function bodyOf() {
		return JSON.parse((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body as string).events[0].properties as Record<string, string>;
	}

	function failure(): Error {
		const error = new TypeError(`failed for me@example.test ${SECRET} /docs?q=${SECRET}`);
		error.stack = STACK;
		return error;
	}

	it.each(ANONYMOUS_STATES)("%s: sends the type, a hash and file:line frames, and no text", async (_label, state) => {
		applyState(state);
		const { reportClientError } = await import("@/components/client-error-reporter");
		reportClientError(failure(), { kind: "onerror" });
		const props = bodyOf();
		expect(props.name).toBe("TypeError");
		expect(props.message).toBe(anonymousMessageHash(failure().message));
		expect(props.stack).toBe("app-1a2b.js:12\npage.js:3\nb.js:7");
		const wire = JSON.stringify(props);
		expect(wire).not.toContain(SECRET);
		expect(wire).not.toContain("example.test");
		expect(wire).not.toContain("/docs");
	});

	it("the control: Allow sends the text as it is, cut to the limits", async () => {
		applyState({ choice: "accepted", signal: null });
		const { reportClientError } = await import("@/components/client-error-reporter");
		const error = failure();
		reportClientError(error, { kind: "onerror" });
		const props = bodyOf();
		expect(props.name).toBe("TypeError");
		expect(props.message).toBe(error.message);
		expect(props.stack).toBe(STACK);
	});

	it("Allow keeps 500, 500 and 2000 characters of a long single-token text", async () => {
		applyState({ choice: "accepted", signal: null });
		const { reportClientError } = await import("@/components/client-error-reporter");
		const error = new Error("m".repeat(900));
		error.name = "n".repeat(900);
		error.stack = "s".repeat(5000);
		reportClientError(error, { kind: "onerror" });
		const props = bodyOf();
		expect([props.message.length, props.name.length, props.stack.length]).toEqual([500, 500, 2000]);
	});
});

// Opus on 0e67b647, MUST 1: an anonymous report with an e-mail address, a Bearer token, a JSON password and the review's
// own message (a name, a phone number, a one-time code, pass=hunter2) in message, name and stack sends none of it.
const PERSONAL = [
	"me@example.test",
	"Authorization: Bearer review_fixture_token",
	'{"password":"two words","secret":"synthetic-value"}',
	"Checkout failed for Jane Roe, phone +1 555 0100, otp 482913, pass=hunter2",
];
const LEAK = /example\.test|Bearer|review_fixture|two words|synthetic|Jane|Roe|555|482913|hunter2|password|CheckoutError|jane/i;

describe("an anonymous report with personal text in message, name and stack sends none of it", () => {
	let fetchMock: ReturnType<typeof vi.fn>;
	beforeEach(() => {
		vi.resetModules();
		vi.stubEnv("NODE_ENV", "production");
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true });
		fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 202 })));
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		cleanup();
		localStorage.removeItem("cookie-consent");
		Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
		Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it.each(PERSONAL.flatMap((text) => ANONYMOUS_STATES.map(([label, state]) => [text, label, state] as const)))("%s, %s: nothing of it is sent", async (text, _label, state) => {
		applyState(state);
		const { reportClientError } = await import("@/components/client-error-reporter");
		const error = new Error(text);
		error.name = `CheckoutError for ${text}`;
		error.stack = `${text}\n    at https://orchestkit.dev/people/jane-roe.example/page.js?x=1:12:5\n    at ${text}`;
		reportClientError(error, { kind: "onerror" });
		const body = (fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body as string;
		const props = JSON.parse(body).events[0].properties as Record<string, string>;
		expect(body).not.toMatch(LEAK);
		expect(props).toMatchObject({ name: "Error", stack: "page.js:12" });
		expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
	});

	it("the gate: the same text in a header-only DNT or Sec-GPC request, and with no consent flag, reaches the handler as none of it", async () => {
		for (const [headers, url] of [
			[{ dnt: "1" }, "https://orchestkit.dev/api/analytics?consent=1"],
			[{ "sec-gpc": "1" }, "https://orchestkit.dev/api/analytics?consent=1"],
			[{}, "https://orchestkit.dev/api/analytics"],
		] as const) {
			let seen = "";
			const handler = async (request: Request) => {
				seen = await request.text();
				return new Response(null, { status: 202 });
			};
			const text = PERSONAL.join(" ");
			const body = JSON.stringify({ project_id: "orchestkit", events: [{ name: "error", path: "/docs", referrer: "", properties: { message: text, name: `CheckoutError for ${text}`, stack: `${text}\n    at https://orchestkit.dev/a/page.js?x=1:12:5`, kind: "onerror" } }] });
			const request = {
				url,
				method: "POST",
				headers: { get: (n: string) => (headers as Record<string, string>)[n.toLowerCase()] ?? null, forEach: (cb: (v: string, k: string) => void) => Object.entries(headers).forEach(([k, v]) => cb(v, k)) },
				text: async () => body,
				clone() {
					return this;
				},
			} as unknown as Request;
			await withConsentGate(handler)(request);
			expect(seen).not.toMatch(LEAK);
			expect(JSON.parse(seen).events[0].properties).toMatchObject({ name: "Error", stack: "page.js:12" });
		}
	});
});
void render;
