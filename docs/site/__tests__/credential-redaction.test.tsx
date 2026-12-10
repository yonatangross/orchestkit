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
		expect(await handlerSees({ dnt: "1" }, "https://orchestkit.dev/api/analytics?consent=1")).toEqual({
			message: "Authorization: Bearer [redacted]",
			stack: "at f [redacted]",
			name: "token=[redacted]",
		});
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
		for (const text of [props.message, props.name, props.stack]) {
			expect(text).toBe("/docs Authorization: Bearer [redacted]");
		}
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
