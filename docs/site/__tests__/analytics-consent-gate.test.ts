// First-party analytics is anonymous until Allow. The route wrapper must hand the
// package handler a request with no IP, country or user-agent header unless the
// browser sent ?consent=1, and the handler's own output must then hold no per-
// visitor value. Enforced here, not by a comment.

import { describe, expect, it } from "vitest";
import {
	IDENTIFYING_HEADERS,
	anonymiseRequest,
	anonymousAddress,
	stripAddressDetails,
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
		["a campaign tag next to the term", "/docs?utm_campaign=launch&q=review%20sample"],
	])("anonymous: the path field loses %s", async (_name, path) => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(pathPost("https://orchestkit.dev/api/analytics", path));
		expect(seen[0].body).not.toContain("review");
		expect(seen[0].body).toContain('"path":"/docs');
	});

	it("anonymous: the campaign tag stays in the path, because the privacy page says so and the ingest reads it", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(pathPost("https://orchestkit.dev/api/analytics", "/docs?utm_campaign=launch&q=review%20sample"));
		expect(JSON.parse(seen[0].body).events[0].path).toBe("/docs?utm_campaign=launch");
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

// Anonymous addresses keep only three named campaign keys with a short slug value, in the one allowlist the
// browser beacon and the server gate share.
describe("anonymousAddress keeps utm_source, utm_medium and utm_campaign slugs and nothing else", () => {
	it.each([
		["a note key", "/docs?q=CURRENT&utm_note=PRIVATE#FRAG", "/docs"],
		["the three keys in order", "/docs?utm_source=news&utm_medium=email&utm_campaign=launch&q=x", "/docs?utm_source=news&utm_medium=email&utm_campaign=launch"],
		["letters, digits, dash and underscore", "/docs?utm_campaign=Spring_2026-sale", "/docs?utm_campaign=Spring_2026-sale"],
		["a value of exactly 64 characters", `/docs?utm_campaign=${"a".repeat(64)}`, `/docs?utm_campaign=${"a".repeat(64)}`],
		["no query at all", "/docs", "/docs"],
		["an absolute address", "https://example.org/a?utm_source=news#f", "https://example.org/a?utm_source=news"],
		["a user name in the path is removed", "/people/me@example.test?q=x&utm_campaign=a", "/people/example.test?utm_campaign=a"],
		["a user name in a path with no query", "/people/me@example.test", "/people/example.test"],
	])("keeps: %s", (_name, input, expected) => {
		expect(anonymousAddress(input)).toBe(expected);
	});

	it.each([
		["a value of 65 characters", `/docs?utm_campaign=${"a".repeat(65)}`],
		["a value with a space", "/docs?utm_campaign=has%20space"],
		["a value with a slash", "/docs?utm_campaign=a%2Fb"],
		["a value that looks like an address", "/docs?utm_campaign=bob@example.com"],
		["a value with a dot", "/docs?utm_source=example.com"],
		["a value that is not ASCII", "/docs?utm_campaign=%C3%BCn%C3%AF"],
		["an empty value", "/docs?utm_campaign="],
		["a key in capitals", "/docs?UTM_CAMPAIGN=launch"],
		["utm_content", "/docs?utm_content=ad1"],
		["utm_term", "/docs?utm_term=review"],
		["utm_id", "/docs?utm_id=7"],
		["a made-up utm key", "/docs?utm_note=PRIVATE"],
		["a key that only starts like a campaign key", "/docs?utm_campaign_x=launch"],
	])("drops: %s", (_name, input) => {
		expect(anonymousAddress(input)).toBe(input.split("?")[0]);
	});

	it("keeps only the first value of a repeated key", () => {
		expect(anonymousAddress("/docs?utm_campaign=a&utm_campaign=b")).toBe("/docs?utm_campaign=a");
	});

	// Only the first value of a key is read. A first value that is not a slug drops the key: the later value, even a
	// good one, is not looked at, so a bad value cannot be skipped to reach another one.
	it.each([
		["a bad value first, then a good one", "/docs?utm_campaign=has%20space&utm_campaign=ok", "/docs"],
		["a too long value first, then a good one", `/docs?utm_source=${"a".repeat(65)}&utm_source=ok`, "/docs"],
		["a good value first, then a bad one", "/docs?utm_medium=email&utm_medium=has%20space", "/docs?utm_medium=email"],
		["a bad value of one key does not drop another key", "/docs?utm_campaign=has%20space&utm_source=news", "/docs?utm_source=news"],
	])("repeated key: %s", (_name, input, expected) => {
		expect(anonymousAddress(input)).toBe(expected);
	});

	it("an anonymous body: a note key never reaches the handler, a campaign slug does", async () => {
		const { seen, handler } = recorder();
		const body = JSON.stringify({
			project_id: "orchestkit",
			events: [{ name: "page_view", path: "/docs?q=CURRENT&utm_note=PRIVATE&utm_campaign=launch#FRAG", properties: {} }],
		});
		await withConsentGate(handler)(
			new Request("https://orchestkit.dev/api/analytics", { method: "POST", headers: FULL_HEADERS, body }),
		);
		expect(JSON.parse(seen[0].body).events[0].path).toBe("/docs?utm_campaign=launch");
		expect(seen[0].body).not.toContain("PRIVATE");
	});
});

// Error messages and stacks hold page addresses (lib/analytics-consent-gate.ts stripAddressDetails). Chromium does not
// percent-encode ")" in a query, and some messages name a path with no scheme.
describe("stripAddressDetails", () => {
	it.each([
		["a plain frame", "at fn (https://x.test/docs?q=a:12:5)", "at fn (https://x.test/docs:12:5)"],
		["a bare frame", "at https://x.test/docs?q=a:12:5", "at https://x.test/docs:12:5"],
		["a query that holds a closing parenthesis", "at fn (https://x.test/docs?q=CUR)RENT:1:2)", "at fn (https://x.test/docs:1:2)"],
		["a query with parentheses on both sides", "at https://x.test/docs?q=(a)(b)#F", "at https://x.test/docs"],
		["a fragment", "at fn (https://x.test/docs#SECRET:7:1)", "at fn (https://x.test/docs:7:1)"],
		["a path with no scheme", "failed to fetch /api/search?q=CURRENT&z=1", "failed to fetch /api/search"],
		["a path with no scheme and a fragment", "bad link /docs/page#SECRET here", "bad link /docs/page here"],
		["a message with two addresses", "from https://a.test/x?q=1 to /b?q=2", "from https://a.test/x to /b"],
		["no address at all", "TypeError: x is undefined", "TypeError: x is undefined"],
		["a ratio is cut too: no token is classified", "took 3/4 of the time?", "took 3/4 of the time"],
		// Chromium does not encode an apostrophe or a parenthesis in a path: the cut is from the start of the address to
		// the end of the token (a space), not at the first punctuation mark.
		// A number after a colon in a query is data, not a source location: a stack frame has line AND column.
		["one number after a colon in a query", "Cannot load [https://review.test/docs?booking=room:734981]", "Cannot load [https://review.test/docs]"],
		["one number after a colon in a fragment", "see /docs#sec:12 now", "see /docs now"],
		["a line and a column are kept", "at run (https://review.test/a.js?v=3:120:45)", "at run (https://review.test/a.js:120:45)"],
		["an apostrophe in the path, in a stack frame", "Error: inline failure\n    at https://x.test/docs/what's-new?q=CURRENT&utm_source=news#F:12:5", "Error: inline failure\n    at https://x.test/docs/what's-new:12:5"],
		["a parenthesis in a relative path, in a message", "Cannot load /docs/guide(v2)?q=CURRENT&utm_source=news#F", "Cannot load /docs/guide(v2)"],
		["a relative path with a parenthesis inside parentheses", "(see /docs/guide(v2)?q=1)", "(see /docs/guide(v2))"],
		["a quoted relative path with an apostrophe", "bad '/docs/what's-new?q=1' here", "bad '/docs/what's-new' here"],
		["a quoted address", 'failed "https://x.test/a?q=1" twice', 'failed "https://x.test/a" twice'],
		// A path token is cut whatever character comes before it, not only after a space, a quote or "(".
		["after an equals sign", "url=/docs?q=CURRENT", "url=/docs"],
		["in square brackets", "[/docs?q=CURRENT#F]", "[/docs]"],
		["in backticks", "`/docs?q=1` failed", "`/docs` failed"],
		["after a colon", "path:/docs?q=CURRENT", "path:/docs"],
		["in a Next.js redirect digest", "NEXT_REDIRECT;replace;/docs?q=CURRENT;307;", "NEXT_REDIRECT;replace;/docs;"],
		["after a comma in braces", '{from:"x",to:/docs?q=1}', '{from:"x",to:/docs}'],
		["a host and a path with no scheme", "orchestkit.dev/docs?q=CURRENT", "orchestkit.dev/docs"],
		["a host, a port and a path with no scheme", "see orchestkit.dev:3000/docs?q=1 now", "see orchestkit.dev:3000/docs now"],
		["a version and a fraction are cut too", "v1.2/3? and/or? 3/4?", "v1.2/3 and/or 3/4"],
		// Any token that holds a slash or a dotted host before its first ? or #, whatever stands before the slash, is cut there.
		["a relative path with a dot", "./docs?q=CURRENT", "./docs"],
		["a relative path with two dots", "../docs?q=CURRENT#F", "../docs"],
		["an alias prefix", "@/docs?q=CURRENT", "@/docs"],
		["a glob prefix", "*/docs?q=CURRENT", "*/docs"],
		["a bang prefix", "!/docs?q=CURRENT", "!/docs"],
		["an ampersand prefix", "&/docs?q=CURRENT", "&/docs"],
		["a plus prefix", "+/docs?q=CURRENT", "+/docs"],
		["a tilde prefix", "~/docs?q=CURRENT", "~/docs"],
		["a backslash prefix", "\\/docs?q=CURRENT", "\\/docs"],
		["curly quotes", "\u201c/docs?q=CURRENT\u201d", "\u201c/docs\u201d"],
		["an arrow prefix", "\u2192/docs?q=CURRENT", "\u2192/docs"],
		["a host with no path", "orchestkit.dev?q=CURRENT", "orchestkit.dev"],
		["localhost with a port and a path", "localhost:3000/docs?q=CURRENT", "localhost:3000/docs"],
		["a plain word with a question mark is cut too", "why?now it fails", "why it fails"],
		// A first ? or # that comes before the path: the token is an address when ANY mark in it follows a slash or a dotted
		// host, and it is cut from its first mark (Opus round 5 SHOULD 1).
		["a query that carries a path in its value", "x?next=/docs?q=CURRENT&utm_source=news#F", "x"],
		["a redirect parameter", "redirect?to=/docs?q=CURRENT&utm_source=news#F", "redirect"],
		["a token that starts with the mark", "?next=/docs?q=CURRENT&utm_source=news#F", ""],
		["a host in the first query value", "login?r=orchestkit.dev/docs?q=CURRENT&utm_source=news#F", "login"],
		["a word with a mark and a value", "why?now=1 and why?later", "why and why"],
		// Codex round 6: a mark inside a query value never saves the rest of the token (nothing is classified).
		["an address inside a query value", "x?next=https://example.test/team/demo?q=sample#F", "x"],
		["an address inside a fragment value", "x#next=https://example.test/team/demo?q=sample", "x"],
		["a host with a trailing dot", "login?r=orchestkit.dev.?token=sample", "login"],
		["an IPv6 host with a port", "[::1]:8080#sample", "[::1]:8080"],
		["an IPv6 host with a query", "[::1]?q=sample", "[::1]"],
		["an index in brackets", "arr[0]?yes and a[1]#x", "arr[0] and a[1]"],
		["a python slice before a mark (Codex round 4)", "values[1:3]#sample", "values[1:3]"],
		["credentials in an address with a query", "https://demo:sample@example.test/a?q=x", "https://example.test/a"],
		["credentials in an address with no query", "see https://demo:sample@example.test/a now", "see https://example.test/a now"],
		["a bare user@ before a host is removed", "mail me@example.test now", "mail example.test now"],
		["a bare user@ in a command", "ssh deploy@example.test now", "ssh example.test now"],
		["a lone @ alias is kept", "@/docs?q=CURRENT", "@/docs"],
		["regex text is over-cut, accepted: a group", "(?:yes/no)?$", "("],
		["regex text is over-cut, accepted: a literal", "bad /(?:yes/no)?$/ here", "bad /( here"],
		// Opus round 7 M1: only real regex syntax is exempt. A query that starts with $ (OData) or a mark after ( is a query.
		["an OData query that starts with $", "https://x.test/odata/Users?$filter=SECRET", "https://x.test/odata/Users"],
		["a $ query with a fragment", "https://x.test/a?$q=SECRET#frag", "https://x.test/a"],
		["a query after an open parenthesis", "https://x.test/a(?q=SECRET", "https://x.test/a("],
		["a fragment after an open parenthesis", "https://x.test/a(#SECRET", "https://x.test/a("],
		["regex text is over-cut, accepted: a lookahead", "(?=a/b)x", "("],
		// Opus round 7 S1: credentials in every URL of a token, protocol-relative ones, and a raw @ in the password.
		["credentials in two URLs of one token", "https://a:b@x.test/,https://c:SECRET@y.test/", "https://x.test/,https://y.test/"],
		["credentials in a protocol-relative URL", "//demo:SECRET@example.test/a", "//example.test/a"],
		["a password with a raw @", "https://demo:p@SECRET@example.test/a", "https://example.test/a"],
		// Opus round 7 S2: a local or numeric host with no scheme.
		["localhost with a port", "localhost:3000?q=SECRET", "localhost:3000"],
		["an IPv4 host with a port", "127.0.0.1:8080?token=SECRET", "127.0.0.1:8080"],
		["an IPv4 host", "192.168.1.10?token=SECRET", "192.168.1.10"],
		// Opus round 7 S3: a redirect parameter is normally percent-encoded.
		["an encoded path in a query value", "redirect?to=%2Fdocs%3Fq%3DSECRET", "redirect"],
		["an encoded path after a bare mark", "?next=%2Fdocs%3Fq%3DSECRET", ""],
		["an encoded address in a query value", "login?next=https%3A%2F%2Fexample.test%2Fa%3Fq%3DSECRET", "login"],
		["a percent sign after a mark", "why?now=100%25 sure", "why sure"],
		// Codex rounds 3 and 4 and Opus round 4, rows not yet listed above.
		["a path in the first query value, no scheme", "x?next=/team/demo", "x"],
		["a $select query", "https://x.test/odata/Users?$select=SECRET", "https://x.test/odata/Users"],
		["a second URL with credentials in one token", "https://a:b@x.test/p,https://c:SECRET@y.test/q", "https://x.test/p,https://y.test/q"],
		["credentials, then a query", "https://demo:sample@example.test/a?q=x", "https://example.test/a"],
		["IPv6 with a port and a fragment", "[::1]:8080#sample", "[::1]:8080"],
		["an IDN host with a query", "example.\u0440\u0444?q=SECRET", "example.\u0440\u0444"],
		["a backslash host with a query", "https:\\\\example.test\\a?q=SECRET", "https:\\\\example.test\\a"],
		// Edge cases of the single pass.
		["an empty string", "", ""],
		["only whitespace", "  \n\t ", "  \n\t "],
		["a lone question mark", "?", ""],
		["a lone number sign", "#", ""],
		["marks between words", "a ? b # c", "a  b  c"],
		["a mark right before the line and column", "at f (?:1:2)", "at f (:1:2)"],
		["an address at the end of a sentence", "could not open https://x.test/a?q=1.", "could not open https://x.test/a."],
		["an address with an apostrophe and parentheses in a frame", "at fn (https://x.test/d/it's(v2)?q=9:3:4)", "at fn (https://x.test/d/it's(v2):3:4)"],
	])("%s", (_name, input, expected) => {
		expect(stripAddressDetails(input)).toBe(expected);
	});
});

// The text of an error is not bounded by the site, so the cut must not be quadratic on adversarial input.
describe("stripAddressDetails on long input", () => {
	it.each([
		["a run of =/", "=/".repeat(16000)],
		["a run of /: in a path", "https://x.test/" + "/:".repeat(16000)],
		["a run of (/", "(/".repeat(16000)],
		["a run of ./?", "./?".repeat(10000)],
		["a run of a?/", "a?/".repeat(10000)],
		["a run of ?", "?".repeat(32000)],
		["a run of ?a", "?a".repeat(16000)],
		["a run of ?a, 100000 characters", "?a".repeat(50000)],
		["a run of a@, no mark", "a@".repeat(50000)],
		["a run of a/@, no mark", "a/@".repeat(33000)],
	])("%s is cut in well under 100 ms", (_name, input) => {
		const start = performance.now();
		stripAddressDetails(input);
		expect(performance.now() - start).toBeLessThan(100);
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
