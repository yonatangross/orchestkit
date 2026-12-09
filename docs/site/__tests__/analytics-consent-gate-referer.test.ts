// @vitest-environment node
// A same-origin Referer carries the address the visitor was on, query string included, so an anonymous request
// (no choice, Decline, Do Not Track or Global Privacy Control) must not hand it to the handler. The node
// environment is on purpose: the DOM test environment drops forbidden header names such as referer when it
// builds a Request, so a test there would pass for the wrong reason.

import { describe, expect, it } from "vitest";
import { withConsentGate } from "@/lib/analytics-consent-gate";

const REFERER = "https://orchestkit.dev/docs?q=review%20sample";
const BODY = JSON.stringify({ project_id: "orchestkit", events: [{ name: "page_view", path: "/docs", properties: {} }] });

function post(url: string, extra: Record<string, string> = {}): Request {
	return new Request(url, {
		method: "POST",
		headers: { "content-type": "application/json", referer: REFERER, ...extra },
		body: BODY,
	});
}

function recorder() {
	const seen: Headers[] = [];
	const handler = async (request: Request) => {
		seen.push(request.headers);
		return new Response(null, { status: 204 });
	};
	return { seen, handler };
}

describe("the Referer header on an anonymous request", () => {
	it("control: the request carries the Referer when it is built", () => {
		expect(post("https://orchestkit.dev/api/analytics").headers.get("referer")).toBe(REFERER);
	});

	it.each([
		["no choice yet", "https://orchestkit.dev/api/analytics", {}],
		["Do Not Track on a consented URL", "https://orchestkit.dev/api/analytics?consent=1", { dnt: "1" }],
		["Global Privacy Control on a consented URL", "https://orchestkit.dev/api/analytics?consent=1", { "sec-gpc": "1" }],
	])("%s: the handler sees no Referer", async (_name, url, extra) => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(post(url, extra));
		expect(seen[0].get("referer")).toBeNull();
	});

	it("full consent keeps the Referer", async () => {
		const { seen, handler } = recorder();
		await withConsentGate(handler)(post("https://orchestkit.dev/api/analytics?consent=1"));
		expect(seen[0].get("referer")).toBe(REFERER);
	});
});
