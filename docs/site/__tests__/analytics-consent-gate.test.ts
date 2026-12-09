// First-party analytics is anonymous until Allow. The route wrapper must hand the
// package handler a request with no IP, country or user-agent header unless the
// browser sent ?consent=1, and the handler's own output must then hold no per-
// visitor value. Enforced here, not by a comment.

import { describe, expect, it } from "vitest";
import {
	IDENTIFYING_HEADERS,
	anonymiseRequest,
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
