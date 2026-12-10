// First-party analytics is anonymous until Allow. The route wrapper must hand the
// package handler a request with no IP, country or user-agent header unless the
// browser sent ?consent=1, and the handler's own output must then hold no per-
// visitor value. Enforced here, not by a comment.

import { describe, expect, it } from "vitest";
import {
	IDENTIFYING_HEADERS,
	anonymiseRequest,
	anonymousAddress,
	hasConsent,
	withConsentGate,
} from "@/lib/analytics-consent-gate";

const FULL_HEADERS = {
	"content-type": "application/json",
	"x-forwarded-for": "203.0.113.7, 10.0.0.1",
	"x-real-ip": "203.0.113.7",
	"x-vercel-ip-country": "IL",
	"x-vercel-ip-city": "Haifa",
	"cf-connecting-ip": "203.0.113.7",
	forwarded: "for=203.0.113.7",
	"user-agent": "Mozilla/5.0 (test)",
};
const BODY = JSON.stringify({
	project_id: "orchestkit",
	events: [{ name: "install_copied", path: "/", properties: { host: "claude", surface: "hero" } }],
});

function post(url: string): Request {
	return new Request(url, { method: "POST", headers: FULL_HEADERS, body: BODY });
}

/** The assertion under test: a request that names no visitor. */
function expectNoIdentifiers(request: Request) {
	for (const name of IDENTIFYING_HEADERS) {
		expect(request.headers.has(name), `${name} must be absent`).toBe(false);
	}
}

/** Stand-in for the package handler: records the request it was given. */
function recorder() {
	const seen: { headers: Headers; body: string }[] = [];
	const handler = async (request: Request) => {
		seen.push({ headers: request.headers, body: await request.text() });
		return new Response(null, { status: 204 });
	};
	return { seen, handler };
}

describe("anonymous until consent", () => {
	it("no choice yet: the handler sees none of the identifying headers", async () => {
		const { seen, handler } = recorder();
		const res = await withConsentGate(handler)(post("https://orchestkit.dev/api/analytics"));
		expect(res.status).toBe(204);
		expect(seen).toHaveLength(1);
		for (const name of IDENTIFYING_HEADERS) expect(seen[0].headers.has(name), name).toBe(false);
	});

	it("declined (the browser sends no consent flag): the same, and the body is intact", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(post("https://orchestkit.dev/api/analytics"));
		expect(seen[0].body).toBe(BODY);
		expect(seen[0].headers.get("content-type")).toBe("application/json");
	});

	it("a flag with any other value is not consent", async () => {
		for (const q of ["?consent=0", "?consent=true", "?consent=", "?consent=1x"]) {
			const out = await anonymiseRequest(post(`https://orchestkit.dev/api/analytics${q}`));
			expectNoIdentifiers(out);
		}
	});

	// Codex review of #5679: the gate stripped identifying headers but handed the analytics handler the search
	// text in the body, so an anonymous request (no choice, Do Not Track or Global Privacy Control) still carried
	// what the visitor typed. The anonymous form is the event name, the page address and plain labels.
	const SEARCH_BODY = JSON.stringify({
		project_id: "orchestkit",
		events: [{ name: "search_zero_result", path: "/docs", properties: { query: "review sample", results: 0 } }],
	});
	const searchPost = (url: string, extra: Record<string, string> = {}) =>
		new Request(url, { method: "POST", headers: { ...FULL_HEADERS, ...extra }, body: SEARCH_BODY });

	// The test DOM's Request drops forbidden header names (dnt, sec-*), so the signal is added the way the edge
	// runtime delivers it: the headers object answers for it.
	const withSignal = (url: string, signal: "dnt" | "sec-gpc"): Request => {
		class Signalled extends Headers {
			override get(name: string) {
				return name.toLowerCase() === signal ? "1" : super.get(name);
			}
		}
		const request = searchPost(url);
		Object.defineProperty(request, "headers", { value: new Signalled(FULL_HEADERS) });
		return request;
	};

	it.each([
		["no choice yet", () => searchPost("https://orchestkit.dev/api/analytics")],
		["Do Not Track on a consented URL", () => withSignal("https://orchestkit.dev/api/analytics?consent=1", "dnt")],
		["Global Privacy Control on a consented URL", () => withSignal("https://orchestkit.dev/api/analytics?consent=1", "sec-gpc")],
	])("%s: the handler sees no search text in the body, and keeps the rest", async (_name, build) => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(build());
		expect(seen[0].body).not.toContain("review sample");
		expect(seen[0].body).toContain("search_zero_result");
		expect(seen[0].body).toContain("/docs");
	});

	// The real beacon (lib/search-beacon.ts) sends path = pathname + search, so a search that put the term in the
	// address (/docs?q=review%20sample) carries it in the path field, not in a search-text key.
	const pathPost = (url: string, path: string, extra: Record<string, unknown> = {}) =>
		new Request(url, {
			method: "POST",
			headers: FULL_HEADERS,
			body: JSON.stringify({
				project_id: "orchestkit",
				events: [{ name: "page_view", path, referrer: "", properties: { results: 3 }, ...extra }],
			}),
		});

	it.each([
		["a q parameter", "/docs?q=review%20sample"],
		["any other free-text parameter", "/docs?search=review%20sample&page=2"],
		["a query that is not a known name", "/docs?find=review%20sample"],
		["a fragment", "/docs#review%20sample"],
		["a campaign tag next to the term", "/docs?utm_source=google&q=review%20sample"],
	])("anonymous: the path field loses %s", async (_name, path) => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(pathPost("https://orchestkit.dev/api/analytics", path));
		expect(seen[0].body).not.toContain("review");
		expect(seen[0].body).toContain('"path":"/docs');
	});

	it("anonymous: a listed source stays in the path, utm_campaign does not", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(pathPost("https://orchestkit.dev/api/analytics", "/docs?utm_campaign=launch&utm_source=google&q=review%20sample"));
		expect(JSON.parse(seen[0].body).events[0].path).toBe("/docs?utm_source=google");
	});

	it("anonymous: an address in url, href or referrer loses its query string and fragment too", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(
			pathPost("https://orchestkit.dev/api/analytics", "/docs", {
				referrer: "https://orchestkit.dev/docs?q=review%20sample#x",
				properties: { url: "https://orchestkit.dev/docs?q=review%20sample", href: "/docs?q=review%20sample" },
			}),
		);
		expect(seen[0].body).not.toContain("review");
	});

	it("Do Not Track on a consented URL: the path loses the search term too", async () => {
		const { seen, handler } = recorder();
		class Signalled extends Headers {
			override get(name: string) {
				return name.toLowerCase() === "dnt" ? "1" : super.get(name);
			}
		}
		const request = pathPost("https://orchestkit.dev/api/analytics?consent=1", "/docs?q=review%20sample");
		Object.defineProperty(request, "headers", { value: new Signalled(FULL_HEADERS) });
		await withConsentGate(handler)(request);
		expect(seen[0].body).not.toContain("review");
	});

	it("full consent keeps the path as it was", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(pathPost("https://orchestkit.dev/api/analytics?consent=1", "/docs?q=review%20sample"));
		expect(JSON.parse(seen[0].body).events[0].path).toBe("/docs?q=review%20sample");
	});

	// The package page-view tracker (HQAnalytics in app/layout.tsx) copies document.referrer into its body; a visitor
	// who came from a page with a search in its address would carry that query, with or without consent.
	const REFERRING = "https://example.org/docs?q=review%20sample&filter=y#f";
	it("no choice yet: a referrer in the body loses its query string and fragment", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(pathPost("https://orchestkit.dev/api/analytics", "/docs", { referrer: REFERRING }));
		expect(seen[0].body).not.toContain("review");
		expect(JSON.parse(seen[0].body).events[0].referrer).toBe("https://example.org/docs");
	});

	// Allow is a choice to send the full address and the referrer, as before this change: the gate must hand the
	// handler the accepted POST byte for byte.
	it("accepted POST /api/analytics?consent=1 forwards the address and the referrer exactly as sent", async () => {
		const { seen, handler } = recorder();
		const body = JSON.stringify({
			project_id: "orchestkit",
			events: [
				{
					name: "page_view",
					path: "/entry?q=PREVIOUS&utm_note=TAG#FRAG",
					referrer: "https://from.test/entry?q=PREVIOUS&utm_note=TAG#FRAG",
					properties: { query: "review sample" },
				},
			],
		});
		const request = new Request("https://orchestkit.dev/api/analytics?consent=1", {
			method: "POST",
			headers: FULL_HEADERS,
			body,
		});
		await withConsentGate(handler)(request);
		expect(seen[0].body).toBe(body);
		for (const name of Object.keys(FULL_HEADERS)) expect(seen[0].headers.has(name), name).toBe(true);
	});

	it("full consent keeps the search text", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(searchPost("https://orchestkit.dev/api/analytics?consent=1"));
		expect(seen[0].body).toBe(SEARCH_BODY);
	});

	it("a body that is not JSON is dropped without consent (fail closed)", async () => {
		const { seen, handler } = recorder();
		const request = new Request("https://orchestkit.dev/api/analytics", { method: "POST", headers: FULL_HEADERS, body: "query=review sample" });
		await withConsentGate(handler)(request);
		expect(seen[0].body).toBe("");
	});

	it("accepted (?consent=1): the full request reaches the handler", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(post("https://orchestkit.dev/api/analytics?consent=1"));
		for (const name of Object.keys(FULL_HEADERS)) expect(seen[0].headers.has(name), name).toBe(true);
		expect(seen[0].headers.get("x-forwarded-for")).toBe("203.0.113.7, 10.0.0.1");
		expect(seen[0].body).toBe(BODY);
	});

	it("hasConsent reads only consent=1", () => {
		expect(hasConsent(post("https://orchestkit.dev/api/analytics?consent=1"))).toBe(true);
		expect(hasConsent(post("https://orchestkit.dev/api/analytics"))).toBe(false);
	});

	// Control: the assertion must be able to fail. A request that still carries one
	// identifying header, or the request exactly as received, makes it throw.
	it("control: the assertion fails on a request that keeps one identifying header", async () => {
		const leaky = await anonymiseRequest(post("https://orchestkit.dev/api/analytics"));
		leaky.headers.set("x-vercel-ip-country", "IL");
		expect(() => expectNoIdentifiers(leaky)).toThrow();
		expect(() => expectNoIdentifiers(post("https://orchestkit.dev/api/analytics"))).toThrow();
	});

	it("control: a handler that is not wrapped sees every header (the old behaviour)", async () => {
		const { seen, handler } = recorder();
		await handler(post("https://orchestkit.dev/api/analytics"));
		expect(seen[0].headers.get("user-agent")).toBe("Mozilla/5.0 (test)");
	});
});

// Operator decision on Codex MUST 5: an anonymous address keeps utm_source and utm_medium only, each only when its value is in a
// short known list (compared in lower case), otherwise the value is "other". utm_campaign, utm_content, utm_term and every
// other key are dropped. A consented request is untouched. One rule for the browser beacon and the server gate.
const SOURCES = ["google", "bing", "duckduckgo", "linkedin", "x", "twitter", "facebook", "instagram", "reddit", "hn", "github", "newsletter", "email", "youtube"];
const MEDIUMS = ["cpc", "social", "email", "referral", "organic", "newsletter", "display", "video"];

describe("anonymousAddress keeps utm_source and utm_medium from a known list and nothing else", () => {
	it.each([
		["a known source", "/docs?utm_source=google", "/docs?utm_source=google"],
		["a known medium", "/docs?utm_medium=cpc", "/docs?utm_medium=cpc"],
		["both, in order", "/docs?utm_medium=email&utm_source=newsletter&q=x", "/docs?utm_source=newsletter&utm_medium=email"],
		["upper case is compared in lower case", "/docs?utm_source=GitHub&utm_medium=Social", "/docs?utm_source=github&utm_medium=social"],
		["every known source", `/docs?utm_source=${SOURCES.join("&utm_source=")}`, "/docs?utm_source=google"],
		["an absolute address", "https://example.org/a?utm_source=hn#f", "https://example.org/a?utm_source=hn"],
		["a user name in the path is removed", "/people/me@example.test?q=x&utm_source=bing", "/people/example.test?utm_source=bing"],
		["no query at all", "/docs", "/docs"],
	])("keeps: %s", (_name, input, expected) => {
		expect(anonymousAddress(input)).toBe(expected);
	});

	it.each(SOURCES)("the source %s is kept", (source) => {
		expect(anonymousAddress(`/docs?utm_source=${source}`)).toBe(`/docs?utm_source=${source}`);
	});
	it.each(MEDIUMS)("the medium %s is kept", (medium) => {
		expect(anonymousAddress(`/docs?utm_medium=${medium}`)).toBe(`/docs?utm_medium=${medium}`);
	});

	it.each([
		["an e-mail address in utm_source", "/docs?utm_source=bob@example.com", "/docs?utm_source=other"],
		["a name in utm_source", "/docs?utm_source=Rowan-Finch", "/docs?utm_source=other"],
		["a source that is a medium", "/docs?utm_source=cpc", "/docs?utm_source=other"],
		["a medium that is a source", "/docs?utm_medium=google", "/docs?utm_medium=other"],
		["an unknown medium", "/docs?utm_medium=podcast", "/docs?utm_medium=other"],
		["a value with a space", "/docs?utm_source=has%20space", "/docs?utm_source=other"],
		["a value of 65 characters", `/docs?utm_medium=${"a".repeat(65)}`, "/docs?utm_medium=other"],
		["an empty value", "/docs?utm_source=", "/docs?utm_source=other"],
		["a value that is not ASCII", "/docs?utm_source=%C3%BCn", "/docs?utm_source=other"],
	])("other: %s", (_name, input, expected) => {
		expect(anonymousAddress(input)).toBe(expected);
	});

	it.each([
		["utm_campaign", "/docs?utm_campaign=launch"],
		["utm_campaign with a slug", "/docs?utm_campaign=Spring_2026-sale"],
		["utm_content", "/docs?utm_content=ad1"],
		["utm_term", "/docs?utm_term=review"],
		["utm_id", "/docs?utm_id=7"],
		["a made-up utm key", "/docs?utm_note=PRIVATE"],
		["a key in capitals", "/docs?UTM_SOURCE=google"],
		["a key that only starts like a campaign key", "/docs?utm_source_x=google"],
		["a free-text key and a fragment", "/docs?q=CURRENT#FRAG"],
	])("drops: %s", (_name, input) => {
		expect(anonymousAddress(input)).toBe(input.split(/[?#]/)[0]);
	});

	it("keeps only the first value of a repeated key", () => {
		expect(anonymousAddress("/docs?utm_source=google&utm_source=bing")).toBe("/docs?utm_source=google");
		expect(anonymousAddress("/docs?utm_source=bob@example.com&utm_source=google")).toBe("/docs?utm_source=other");
	});

	it("an anonymous body: only a listed value reaches the handler, utm_campaign never does", async () => {
		const { seen, handler } = recorder();
		const body = JSON.stringify({
			project_id: "orchestkit",
			events: [{ name: "page_view", path: "/docs?q=CURRENT&utm_note=PRIVATE&utm_campaign=launch&utm_source=bob@example.com&utm_medium=email#FRAG", properties: {} }],
		});
		await withConsentGate(handler)(new Request("https://orchestkit.dev/api/analytics", { method: "POST", headers: FULL_HEADERS, body }));
		expect(JSON.parse(seen[0].body).events[0].path).toBe("/docs?utm_source=other&utm_medium=email");
		expect(seen[0].body).not.toMatch(/PRIVATE|launch|bob|example\.com|CURRENT/);
	});

	it("the control: a consented request keeps every utm key and value as sent", async () => {
		const { seen, handler } = recorder();
		const path = "/docs?utm_campaign=launch&utm_source=bob@example.com&utm_content=ad1&utm_term=review";
		const body = JSON.stringify({ project_id: "orchestkit", events: [{ name: "page_view", path, properties: {} }] });
		await withConsentGate(handler)(new Request("https://orchestkit.dev/api/analytics?consent=1", { method: "POST", headers: FULL_HEADERS, body }));
		expect(JSON.parse(seen[0].body).events[0].path).toBe(path);
	});
});

describe("Do Not Track and Global Privacy Control on the request", () => {
	// The test DOM's Request refuses to hold forbidden header names (dnt, sec-*), as a
	// browser's does; the edge runtime that serves the route does not. So the header
	// lookup is exercised through a minimal request-shaped object.
	function requestWith(headerValues: Record<string, string>): Request {
		return {
			url: "https://orchestkit.dev/api/analytics?consent=1",
			headers: { get: (name: string) => headerValues[name.toLowerCase()] ?? null },
		} as unknown as Request;
	}

	it.each([
		["dnt", "1"],
		["sec-gpc", "1"],
	])("%s: 1 forces the anonymous form even with ?consent=1", (name, value) => {
		expect(hasConsent(requestWith({ [name]: value }))).toBe(false);
	});

	it("control: no signal, or dnt: 0, does not block consent", () => {
		expect(hasConsent(requestWith({}))).toBe(true);
		expect(hasConsent(requestWith({ dnt: "0" }))).toBe(true);
	});
});
