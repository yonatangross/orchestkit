// c9's decision on #5716 (re-cut of 52c148d8): an anonymous error report sends NO free text. It carries a closed-set error
// type (TypeError, else Error), a short hash of the message for grouping, and the stack frames as file:line:column with no
// query and no path values. Anonymous means no choice, Decline, Do Not Track or Global Privacy Control; a consented report
// is untouched. Also here: a path segment whose percent escapes do not decode is dropped whole as :bad, and an encoded ? or
// # (%3F, %23, at any decode depth) ends the path exactly like a literal one: nothing after it is kept.

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anonymousErrorType, anonymousMessageHash, anonymousPath, anonymousReferrer, anonymousStack, withConsentGate } from "@/lib/analytics-consent-gate";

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
		["page_view", "Error"],
		["Rowan.Finch", "Error"],
		["Rowan", "Error"],
		["RowanFinchError", "Error"],
		["Error", "Error"],
		["RangeError", "RangeError"],
		["SyntaxError", "SyntaxError"],
		["ReferenceError", "ReferenceError"],
		["EvalError", "EvalError"],
		["URIError", "URIError"],
		["AggregateError", "AggregateError"],
		["DOMException", "DOMException"],
		["ChunkLoadError", "ChunkLoadError"],
		["typeerror", "Error"],
		["Load /docs?q=fixture", "Error"],
		["me@example.test", "Error"],
		["", "Error"],
		["A".repeat(41), "Error"],
		["jane.roe", "Error"],
		["row-1", "Error"],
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

	it("a stack becomes file:line:column frames only, with no message line, no query, no path and no e-mail", () => {
		expect(anonymousStack(STACK)).toBe("app-1a2b.js:12:5\npage.js:3:4\nb.js:7:9");
	});

	it("a cleaned stack is cleaned to itself", () => {
		const once = anonymousStack(STACK);
		expect(anonymousStack(once)).toBe(once);
	});

	it.each([
		["a frame whose query holds a path", "at https://x.test/a/x.js?next=/team/b.js:1:2", "x.js:1:2"],
		["a frame with credentials", "at https://demo:sample@x.test/a/y.js:5:6", "y.js:5:6"],
		["a file name that holds an @", "at https://x.test/people/me@example.test:5:6", ""],
		["a frame with an encoded e-mail", "at https://x.test/people/me%40example.test:5:6", ""],
		["no frames at all", "just words", ""],
		["Codex: the last word of a message header (Rowan.Finch:482913)", "Report for Rowan.Finch:482913\n    at https://x.test/a.js:1:2", "a.js:1:2"],
		["a header with an @ before a location", "Error: me@a.js:1:2", ""],
		["an async frame", "    at async fn (https://x.test/_next/a.js:9:8)", "a.js:9:8"],
		["a Firefox frame with no function", "@https://x.test/_next/a.js:9:8", "a.js:9:8"],
		["a frame with no function", "    at https://x.test/a.js:9:8", "a.js:9:8"],
		["a frame with only a line is not the engine grammar", "    at https://x.test/a.js:9", ""],
		["a message line ending in a dotted word and a number", "Error: lookup failed for rowan.finch:1\n    at https://x.test/a.js:1:2", "a.js:1:2"],
		["a frame on the page itself", "render@https://orchestkit.dev/people/jane.roe:3:4", ""],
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

// Opus on 3913c30b, MUST 1 and 2: a segment that does not decode (a stray or malformed %, or more encoding rounds than are
// read) is dropped whole and replaced by :bad, never cut at the % (that kept the local part, or the whole address when it
// was written with a literal @), and never kept as it came. Control: origin/main and 0e67b647 removed the user name here.
describe("anonymousPath: a segment that does not decode is dropped whole as :bad", () => {
	it.each([
		["a literal e-mail then a stray percent", "/people/jane.roe@example.test%", "/people/:bad"],
		["a literal e-mail then a malformed escape", "/people/jane.roe@example.test%zz", "/people/:bad"],
		["a literal e-mail then a truncated UTF-8 sequence", "/people/jane.roe@example.test%E0%A4", "/people/:bad"],
		["an encoded e-mail then a malformed escape", "/people/jane.roe%40example.test%zz", "/people/:bad"],
		["an encoded e-mail then a truncated UTF-8 sequence", "/people/me%40example.test%E0%A4", "/people/:bad"],
		["a double-encoded e-mail then a stray percent", "/people/jane.roe%2540example.test%", "/people/:bad"],
		["an encoded @ in the same run as a truncated escape", "/people/me%40%E0%A4example.test", "/people/:bad"],
		["a bad escape before the e-mail", "/people/%zzme%40example.test", "/people/:bad"],
		["a stray percent with no address", "/people/me%", "/people/:bad"],
		["Codex: a literal e-mail and a trailing percent", "/u/me@example.test%", "/u/:bad"],
		// Codex on 7e4187ee: a segment that does not decode ends the path like a mark does: nothing after it is kept.
		["a malformed escape ends the path", "/docs/100%/index", "/docs/:bad"],
		["a truncated UTF-8 sequence ends the path", "/people/jane.roe@example.test%E0%A4/more/stuff", "/people/:bad"],
		["the decode limit ends the path", "/u/me%252525252540example.test/index", "/u/:bad"],
		["seven rounds end the path", "/u/me%25252525252540example.test/a/b", "/u/:bad"],
		["a bad segment first, a good one after", "/%zz/people/me%40example.test", "/:bad"],
		["six rounds of encoding", "/u/me%252525252540example.test", "/u/:bad"],
		["seven rounds of encoding", "/u/me%25252525252540example.test", "/u/:bad"],
		// Codex on fdcd8f5b: an encoded ? or # ends the path like a literal one. Keeping the decoded suffix (as %3Ftoken=fixture)
		// kept a credential value. Main sent /u/Example.test%3Ftoken=fixture here too.
		["Codex: an encoded query mark ends the path", "/u/me%40Example.test%3Ftoken%3Dfixture", "/u/Example.test"],
		["a double-encoded query mark ends the path", "/u/me%40Example.test%253Ftoken%253Dfixture", "/u/Example.test"],
		["an encoded number sign ends the path", "/u/me%40Example.test%23frag", "/u/Example.test"],
		["a double-encoded number sign ends the path", "/u/me%40Example.test%2523frag", "/u/Example.test"],
		["three rounds deep", "/u/me%40Example.test%25253Ftoken", "/u/Example.test"],
		["the later segments are dropped too", "/u/me%40a%3Fx/more/stuff", "/u/a"],
		["an encoded query mark with no user name", "/docs/a%3Fb=c", "/docs/a"],
		["an encoded number sign before the user name", "/u/x%23y@z", "/u/x"],
		["a literal e-mail then an encoded query mark", "/u/me@Example.test%3Ftoken%3Dfixture", "/u/Example.test"],
		["an encoded slash is still escaped", "/u/me%40a%2Fb", "/u/a%2Fb"],
		["the control: a good escape and an e-mail", "/people/me%40example.test", "/people/example.test"],
		["the control: a literal e-mail", "/people/me@example.test", "/people/example.test"],
		["the control: an encoded percent sign", "/docs/100%2525", "/docs/100%2525"],
		["the control: a plain encoded space", "/docs/a%20b", "/docs/a%20b"],
		["the control: an encoded percent and no mark", "/docs/a%25b", "/docs/a%25b"],
		["the control: a lone alias", "/@scope/pkg", "/@scope/pkg"],
	])("%s", (_label, path, expected) => {
		expect(anonymousPath(path)).toBe(expected);
	});

	it.each([
		["https://r.test/u/jane.roe@example.test%?q=1", "https://r.test/u/:bad"],
		["https://r.test/u/me%40example.test%zz#f", "https://r.test/u/:bad"],
		["https://r.test/u/me%252525252540example.test", "https://r.test/u/:bad"],
		["https://r.test/u/me%40example.test", "https://r.test/u/example.test"],
	])("the referrer %s is sent as %s", (referrer, expected) => {
		expect(anonymousReferrer(referrer)).toBe(expected);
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
		expect(props.stack).toBe("app-1a2b.js:12:5\npage.js:3:4\nb.js:7:9");
		expect(props.kind).toBe("boundary");
		expect(JSON.stringify(seen)).not.toContain(SECRET);
		expect(JSON.stringify(seen)).not.toContain("example.test");
	});

	it("an object under message, stack or name is dropped, not walked", async () => {
		const body = JSON.stringify({ project_id: "orchestkit", events: [{ name: "error", path: "/docs", referrer: "", properties: { message: { text: "me@example.test" }, name: { a: "jane" }, stack: ["at x.js:1"], kind: "boundary" } }] });
		let seen = "";
		const request = {
			url: "https://orchestkit.dev/api/analytics",
			method: "POST",
			headers: { get: () => null, forEach: () => {} },
			text: async () => body,
			clone() {
				return this;
			},
		} as unknown as Request;
		await withConsentGate(async (r) => {
			seen = await r.text();
			return new Response(null, { status: 202 });
		})(request);
		expect(seen).not.toMatch(/example|jane|x\.js/);
		expect(JSON.parse(seen).events[0].properties).toEqual({ kind: "boundary" });
	});

	it("a name that is not an error's stays: the search beacon's name is not reduced to Error (Codex SHOULD)", async () => {
		const body = JSON.stringify({ project_id: "orchestkit", events: [{ name: "search:zero-results", path: "/docs", referrer: "", properties: { name: "search:zero-results", results: 0 } }] });
		let seen = "";
		const request = {
			url: "https://orchestkit.dev/api/analytics",
			method: "POST",
			headers: { get: () => null, forEach: () => {} },
			text: async () => body,
			clone() {
				return this;
			},
		} as unknown as Request;
		await withConsentGate(async (r) => {
			seen = await r.text();
			return new Response(null, { status: 202 });
		})(request);
		expect(JSON.parse(seen).events[0].properties).toEqual({ name: "search:zero-results", results: 0 });
		expect(JSON.parse(seen).events[0].name).toBe("search:zero-results");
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
		expect(props.stack).toBe("app-1a2b.js:12:5\npage.js:3:4\nb.js:7:9");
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
		expect(props).toMatchObject({ name: "Error", stack: "page.js:12:5" });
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
			expect(JSON.parse(seen).events[0].properties).toMatchObject({ name: "Error", stack: "page.js:12:5" });
		}
	});
});
void render;
