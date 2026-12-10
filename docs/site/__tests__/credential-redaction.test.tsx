// Anonymous error text must redact credential-shaped content whatever its length: an Authorization header, a Bearer or
// Basic credential, a token=, key=, secret= or password= value, and the well-known token prefixes (ghp_, gho_, ghs_, npm_,
// sk-). Text sent after Allow is not touched. The rule lives in stripAddressDetails (lib/analytics-consent-gate.ts), which
// the error reporter calls in the browser and the gate calls for an anonymous request.

import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stripAddressDetails, withConsentGate } from "@/lib/analytics-consent-gate";

const GH = `ghp_${"a1B2".repeat(9)}`;
const NPM = `npm_${"Zz9y".repeat(9)}`;
const SK = `sk-${"proj1234".repeat(5)}`;
// Built at run time: a literal example key in a source file trips every secret scanner.
const AWS = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
const GITLAB = ["glpat", "-", "abcdefghij0123456789"].join("");

describe("stripAddressDetails redacts credential-shaped text", () => {
	it.each([
		["an Authorization header with Bearer", "Authorization: Bearer review_fixture", "Authorization: Bearer [redacted]"],
		["an Authorization header with Basic", "Authorization: Basic dXNlcjpwYXNzd29yZA==", "Authorization: Basic [redacted]"],
		["an Authorization header with no scheme", "Authorization: abc123def", "Authorization: [redacted]"],
		["a lower-case header name", "authorization: bearer review_fixture", "authorization: bearer [redacted]"],
		["a proxy header", "Proxy-Authorization: Basic dXNlcjpwYXNzd29yZA==", "Proxy-Authorization: Basic [redacted]"],
		["a Bearer credential in prose", "failed with Bearer eyJhbGciOiJIUzI1NiJ9.e30.abcdef", "failed with Bearer [redacted]"],
		["a Bearer credential in brackets", "(Bearer review_fixture)", "(Bearer [redacted])"],
		["a token value", "token=abc123def", "token=[redacted]"],
		["an api key with a following word", "api_key=sk12345678 more", "api_key=[redacted] more"],
		["a header-style api key", "x-api-key=abcdef123456", "x-api-key=[redacted]"],
		["an access token", "access_token=ya29.a0AfH6SMB", "access_token=[redacted]"],
		["a password that stops at an ampersand", "password=hunter2&x=1", "password=[redacted]&x=1"],
		["a JSON secret", 'x {"secret":"abc123","y":1}', 'x {"secret":"[redacted]","y":1}'],
		["a colon and a space", "password: hunter2", "password: [redacted]"],
		["a GitHub token", `cloning ${GH} failed`, "cloning [redacted] failed"],
		["an npm token", `using ${NPM} now`, "using [redacted] now"],
		["an OpenAI-style key", `key ${SK}`, "key [redacted]"],
		["a GitHub token in a URL value", `https://x.test/a/${GH}`, "https://x.test/a/[redacted]"],
		// Opus on a764569c, MUST 2: no space after the colon. The scheme stays, the credential goes.
		["a fused Authorization:Bearer", "Authorization:Bearer secretvalue123", "Authorization:Bearer [redacted]"],
		["a fused Proxy-Authorization:Basic", "Proxy-Authorization:Basic dXNlcjpwYXNzd29yZA==", "Proxy-Authorization:Basic [redacted]"],
		["a fused header in lower case", "authorization:bearer secretvalue123", "authorization:bearer [redacted]"],
		["a fused header with the credential itself", "Authorization:abc123def", "Authorization:[redacted]"],
		["a fused header in a log line", "curl -H Authorization:Bearer secretvalue123 -X POST", "curl -H Authorization:Bearer [redacted] -X POST"],
		["a Bearer colon form", "Bearer: eyJhbGciOiJIUzI1NiJ9.e30.sig", "Bearer: [redacted]"],
		// Opus SHOULD 1: the usual JavaScript spellings.
		["a camel-case access token", "accessToken=abcdef", "accessToken=[redacted]"],
		["a camel-case refresh token with a colon", "refreshToken: abcdef", "refreshToken: [redacted]"],
		["a camel-case client secret", "clientSecret=abc123", "clientSecret=[redacted]"],
		["a camel-case JSON value", '{"accessToken":"abc123"}', '{"accessToken":"[redacted]"}'],
		// Opus NITs: session names and two more token shapes.
		["a session cookie value", "Cookie: session=abc123", "Cookie: session=[redacted]"],
		["a session id", "sessionid=abc123def", "sessionid=[redacted]"],
		["an AWS access key id", `using ${AWS} now`, "using [redacted] now"],
		["a GitLab token", `${GITLAB} failed`, "[redacted] failed"],
		// Codex on a764569c, MUST 3: JSON-shaped credentials, quoted values with spaces, a space after the colon.
		["a JSON secret with a space after the colon", '{"secret": "sample"}', '{"secret": "[redacted]"}'],
		["a JSON password of two words", '{"password":"two words"}', '{"password":"[redacted]"}'],
		["a JSON password of two words and a space", '{"password": "two words here", "ok": 1}', '{"password": "[redacted]", "ok": 1}'],
		["a JSON value with an escaped quote", '{"password":"a\\"b c"}', '{"password":"[redacted]"}'],
		["a JSON number", '{"token": 12345}', '{"token": "[redacted]"}'],
		["a JSON object under a credential name", '{"auth":{"secret":"s t"}}', '{"auth":{"secret":"[redacted]"}}'],
		["a JSON authorization header value", '{"authorization": "Bearer abc def"}', '{"authorization": "[redacted]"}'],
		// Codex NIT on a764569c: a secret inside the part of a token that the address cut removes leaves nothing behind.
		["a prefixed secret in a query value", `why?value=${GH}`, "why"],
		// The closing quote and brace are wrapping punctuation and stay, as they do for any token cut at a mark (x?{"a":"b"}).
		["a JSON credential after a question mark", 'x?{"secret":"v w"}', 'x"}'],
		["the control: the same token with no credential in it", 'x?{"a":"b"}', 'x"}'],
		["a prefixed secret in a fragment", `/docs#${NPM}`, "/docs"],
		// Opus on 52c148d8, SHOULD 2 and 3: the = separator hands off like the colon, and the shapes of an error body.
		["Authorization= with Bearer", "Authorization=Bearer abcdefgh123", "Authorization=Bearer [redacted]"],
		["authorization= with Basic", "authorization=Basic dXNlcjpwYXNz", "authorization=Basic [redacted]"],
		["Authorization= with a credential and no scheme", "Authorization=abcdefgh123", "Authorization=[redacted]"],
		["a JSON string inside a JSON string", '{\\"secret\\":\\"abcsecret\\"}', '{\\"secret\\":\\"[redacted]\\"}'],
		["a JavaScript inspect form with quoted words", "{ password: 'two words' }", "{ password: '[redacted]' }"],
		["single quotes around the name and the value", "{'password': 'two words'}", "{'password': '[redacted]'}"],
		["spaces around the equals sign", "password = hunter2", "password = [redacted]"],
		["spaces around the colon", "secret : abc123 and more", "secret : [redacted] and more"],
		["a value of two words after an equals sign in quotes", 'token="two words" next', 'token="[redacted]" next'],
		["a stack frame location after a credential value in the query", "at fn (https://x.test/docs?token=abc:12:5)", "at fn (https://x.test/docs:12:5)"],
		["a bare location after a credential word stays a location", "at f (https://x.test/secret:7:1)", "at f (https://x.test/secret:7:1)"],
		// Codex on 52c148d8: quoted values of several words, spellings, and a header inside a token the cut removes.
		["a quoted password of two words after an equals sign", 'password="first second"', 'password="[redacted]"'],
		["a quoted password of three words in a sentence", 'login failed: password="a b c" for user', 'login failed: password="[redacted]" for user'],
		["a name in mixed case", "PaSsWoRd=fixture", "PaSsWoRd=[redacted]"],
		["a name in upper case", "API_KEY=abcdef123456", "API_KEY=[redacted]"],
		["a JSON key written with a unicode escape", '{"se\\u0063ret":"synthetic-value"}', '{"secret":"[redacted]"}'],
		["a JSON key written with a hex escape", '{"pass\\x77ord":"synthetic value"}', '{"password":"[redacted]"}'],
		["a header after a question mark in the same token", "why?Authorization:Bearer fixture", "why [redacted]"],
		["a header with an equals sign after a question mark", "why?Authorization=Bearer fixture", "why [redacted]"],
		["the Codex case, short", "/docs?q=aaaa Authorization: Bearer review_fixture", "/docs Authorization: Bearer [redacted]"],
	])("%s", (_name, input, expected) => {
		expect(stripAddressDetails(input)).toBe(expected);
	});

	it.each([
		["the word bearer in prose", "the bearer of bad news", "the bearer of bad news"],
		["the word basic in prose", "a basic usage example", "a basic usage example"],
		["Basic with a short word after it", "Basic setup failed", "Basic setup failed"],
		["monkey is no key", "monkey=banana", "monkey=banana"],
		["keyboard is no key", "keyboard=us", "keyboard=us"],
		["tokenizer is no token", "tokenizer=bert", "tokenizer=bert"],
		["an error that mentions a key", "Error: key not found", "Error: key not found"],
		["an Authorization word with no colon", "Authorization header missing", "Authorization header missing"],
		["a word that ends in sk-", "task-abcdefghijklmnopqrstuv", "task-abcdefghijklmnopqrstuv"],
		["sk- with a short tail", "sk-short", "sk-short"],
		["a plain message", "TypeError: x is undefined", "TypeError: x is undefined"],
		["a credential name inside a longer word, quoted", "{ monkey: 'two words', keyboard = us }", "{ monkey: 'two words', keyboard = us }"],
		["JSON with no credential name", '{"name": "two words", "monkey": "x y", "keyboard": "us layout"}', '{"name": "two words", "monkey": "x y", "keyboard": "us layout"}'],
		["a camel-case word with no credential in it", "monkeyBusiness=banana tokenizerName=bert", "monkeyBusiness=banana tokenizerName=bert"],
		["AKIA with a short tail", "AKIA1234", "AKIA1234"],
	])("the control: %s", (_name, input, expected) => {
		expect(stripAddressDetails(input)).toBe(expected);
	});
});

describe("the redaction is linear on adversarial input", () => {
	it.each([
		["=", "=".repeat(100000)],
		["a=", "a=".repeat(50000)],
		["token=", "token=".repeat(16000)],
		["Bearer ", "Bearer ".repeat(14000)],
		["Authorization: ", "Authorization: ".repeat(6000)],
		["sk-", "sk-".repeat(33000)],
		["ghp_", "ghp_".repeat(25000)],
		["a-b_", "a-b_".repeat(25000)],
		['"a":', '"a":'.repeat(25000)],
		['"a" ', '"a" '.repeat(25000)],
		['"secret":"', '"secret":"'.repeat(10000)],
		["an unterminated JSON value", `"secret":"${"x".repeat(100000)}`],
		['"a":"\\', '"a":"\\'.repeat(20000)],
	])("a run of %s (100000 characters) takes well under 100 ms", (_name, input) => {
		const start = performance.now();
		stripAddressDetails(input);
		expect(performance.now() - start).toBeLessThan(100);
	});
});

describe("the gate redacts the error text of an anonymous request, and leaves a consented one", () => {
	const BODY = {
		project_id: "orchestkit",
		events: [{ name: "error", path: "/docs", referrer: "", properties: { message: "Authorization: Bearer review_fixture", stack: `at f ${GH}`, name: "token=abc123def" } }],
	};

	async function handlerSees(headers: Record<string, string>, url: string) {
		let seen: { events: { properties: Record<string, string> }[] } | null = null;
		const handler = async (req: Request) => {
			seen = JSON.parse(await req.text());
			return new Response(null, { status: 204 });
		};
		const req = {
			url,
			method: "POST",
			headers: { get: (n: string) => headers[n.toLowerCase()] ?? null, forEach: (cb: (v: string, k: string) => void) => Object.entries(headers).forEach(([k, v]) => cb(v, k)) },
			text: async () => JSON.stringify(BODY),
			clone() {
				return this;
			},
		} as unknown as Request;
		await withConsentGate(handler)(req);
		return (seen as unknown as { events: { properties: Record<string, string> }[] }).events[0].properties;
	}

	it("a header-only privacy signal: the handler gets the redacted text", async () => {
		const props = await handlerSees({ dnt: "1" }, "https://orchestkit.dev/api/analytics?consent=1");
		// The gate sends no free text: a hash, an error type and file:line frames. None of the credential is left.
		expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(props.name).toBe("Error");
		expect(props.stack).toBe("");
		expect(JSON.stringify(props)).not.toMatch(/Bearer|review_fixture|token=/);
	});

	it("the control: a consented request reaches the handler as it was sent", async () => {
		expect(await handlerSees({}, "https://orchestkit.dev/api/analytics?consent=1")).toEqual(BODY.events[0].properties);
	});
});

describe("the error reporter redacts anonymous text at any length, and sends consented text as it is", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		const fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		vi.stubGlobal("fetch", fetched);
		Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true, writable: true });
	});
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	async function sent(error: Error): Promise<{ message: string; stack: string; name: string }> {
		vi.resetModules();
		const { reportClientError } = await import("@/components/client-error-reporter");
		reportClientError(error);
		const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
		return JSON.parse(String((calls[0] as unknown as [string, RequestInit])[1].body)).events[0].properties;
	}

	it.each([
		["short", 20, 20, 20],
		["long, inside the scan of four times the limit", 1900, 1900, 7900],
	])("%s: the credential after a long first token is redacted in message, name and stack", async (_label, m, n, s) => {
		const make = (len: number) => `/docs?q=${"a".repeat(len)} Authorization: Bearer review_fixture`;
		const err = new Error(make(m));
		err.name = make(n);
		err.stack = make(s);
		const props = await sent(err);
		// No free text leaves an anonymous report at all: a hash, an error type and no frames.
		expect(props.message).toMatch(/^msg:[0-9a-f]{8}$/);
		expect(props.name).toBe("Error");
		expect(props.stack).toBe("");
		expect(JSON.stringify(props)).not.toMatch(/Bearer|review_fixture/);
	});

	it("Allow: the text is sent as it is, credential-shaped or not", async () => {
		localStorage.setItem("cookie-consent", "accepted");
		const err = new Error("Authorization: Bearer review_fixture");
		err.name = "token=abc123def";
		err.stack = `at f ${GH}`;
		const props = await sent(err);
		expect(props).toMatchObject({ message: "Authorization: Bearer review_fixture", name: "token=abc123def", stack: `at f ${GH}` });
	});
});
