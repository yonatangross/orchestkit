// The Lab footer (scripts/lab-manifest.mjs CHROME_SCRIPT) is a copy of the anonymous page-view rule in ES5, because it is an
// inline script on a static page: it cannot import lib/analytics-consent-gate.ts. Copy of anonymousPath and
// anonymousReferrer, may drift: THIS test is what fails when the footer and the library disagree (leak 3 of issue 5716:
// the footer posted a referrer path with an e-mail address).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { anonymousPath, anonymousReferrer } from "@/lib/analytics-consent-gate";
import { labFooterScript } from "./helpers/lab-footer-script";

const SITE = resolve(__dirname, "..");

function footer(): string {
	return labFooterScript(readFileSync(resolve(SITE, "public/lab/headless-deferral-split.html"), "utf8"));
}

/** What the footer posts for a visit with this referrer and path: the event body, parsed. */
function posted(referrer: string, pathname: string): { path: string; referrer: string } {
	let body = "";
	const self = {};
	runInNewContext(footer(), {
		window: { self, top: self },
		document: { referrer, getElementById: () => null },
		location: { hostname: "orchestkit.dev", pathname },
		fetch: (_url: string, init: { body: string }) => {
			body = init.body;
			return { catch: () => null };
		},
		URL,
		JSON,
		Date,
	});
	return JSON.parse(body).events[0];
}

const REFERRERS = [
	"https://review.test/people/me@example.test?q=test",
	"https://review.test/people/me%40example.test#frag",
	"https://review.test/people/me%2540example.test",
	"https://review.test/people/me%40example.test%zz",
	"https://review.test/people/me%EF%BC%A0example.test",
	"https://review.test/people/me\uFF20example.test",
	"https://orchestkit.dev/docs?q=x&filter=y#f",
	"https://from.test/",
	"https://from.test",
	"https://demo:sample@from.test/a/b?c=d",
	"android-app://com.example.app/people/me@example.test",
	"",
	"not an address?q=1",
	"https://r.test/u/jane.roe@example.test%?q=1",
	"https://r.test/u/me%252525252540example.test",
];

const PATHS = ["/lab/x", "/u/me%40Example.test%3Ftoken%3Dfixture", "/u/me%40Example.test%23frag", "/u/me%40a%2Fb", "/u/me%2540Example.test%253Ftoken", "/people/me%40%E0%A4example.test", "/people/me%40example.test%", "/people/me%40example.test%E0%A4", "/people/me%zz%2540example.test", "/people/me\uFF20example.test", "/people/me\uFE6Bexample.test", "/people/me%EF%B9%ABexample.test", "/docs/%E2%9C%93-done", "/people/me%2540example.test", "/people/me%252540example.test", "/docs/100%2525", "/lab/people/me@example.test", "/lab/people/me%40example.test", "/@scope/pkg", "/a%20b/100%", "/people/jane.roe@example.test%", "/people/jane.roe@example.test%zz", "/people/jane.roe@example.test%E0%A4", "/people/jane.roe%40example.test%zz", "/people/jane.roe%2540example.test%", "/u/me%252525252540example.test", "/u/me%25252525252540example.test", "/people/me%", "/u/me%40Example.test%3Ftoken%3Dfixture", "/u/me%40Example.test%253Ftoken", "/u/me%40a%3Fx/more/stuff", "/docs/a%3Fb=c", "/docs/100%/index", "/u/me%252525252540example.test/index"];

describe("the Lab footer page view carries the same referrer and path as the library cleans", () => {
	it.each(REFERRERS)("referrer %j", (referrer) => {
		expect(posted(referrer, "/lab/x").referrer).toBe(anonymousReferrer(referrer));
	});

	it.each(PATHS)("path %j", (pathname) => {
		expect(posted("", pathname).path).toBe(anonymousPath(pathname));
	});

	// Codex NIT: the rows above compare the footer with the library, so both could leak and still pass. These two have their
	// own expected strings.
	it.each([
		["/u/me@example.test%", "/u/:bad"],
		["/u/me%25252525252540example.test", "/u/:bad"],
		["/people/jane.roe@example.test%zz", "/people/:bad"],
		["/u/me%40Example.test%3Ftoken%3Dfixture", "/u/Example.test"],
		["/u/me%40Example.test%253Ftoken", "/u/Example.test"],
		["/u/me%40a%3Fx/more/stuff", "/u/a"],
		["/docs/100%/index", "/docs/:bad"],
		["/u/me%252525252540example.test/index", "/u/:bad"],
		["/people/jane.roe@example.test%zz/more/stuff", "/people/:bad"],
	])("path %j is sent as %j", (pathname, expected) => {
		expect(posted("", pathname).path).toBe(expected);
	});

	it("the review's case: a same-origin referrer with an e-mail address in its path", () => {
		expect(posted("https://review.test/people/me@example.test?q=test", "/lab/x").referrer).toBe("https://review.test/people/example.test");
	});
});

// Codex on a764569c, MUST 4: the playground that shows what an anonymous error report keeps must not itself send a page
// view when it is opened on its own. A page opts out with <meta name="ork-lab-analytics" content="off"> in its source; the
// generator then leaves the beacon out of its footer script and keeps the rest (the framed page still drops the footer).
function runFooterOf(page: string, framed: boolean): { fetches: number; removed: boolean } {
	const script = labFooterScript(readFileSync(resolve(SITE, `public/lab/${page}.html`), "utf8"));
	let fetches = 0;
	let removed = false;
	const self = {};
	runInNewContext(script, {
		window: { self, top: framed ? {} : self },
		document: {
			referrer: "https://from.test/entry",
			getElementById: () => ({
				remove: () => {
					removed = true;
				},
			}),
		},
		location: { hostname: "orchestkit.dev", pathname: `/lab/${page}.html` },
		fetch: () => {
			fetches++;
			return { catch: () => null };
		},
		URL,
		JSON,
		Date,
	});
	return { fetches, removed };
}

describe("the standalone playground sends no page view", () => {
	it("opened on its own: zero requests, footer kept", () => {
		expect(runFooterOf("anonymous-error-text", false)).toEqual({ fetches: 0, removed: false });
	});

	it("framed: zero requests, footer removed", () => {
		expect(runFooterOf("anonymous-error-text", true)).toEqual({ fetches: 0, removed: true });
	});

	it("the control: any other Lab page opened on its own posts one page view", () => {
		expect(runFooterOf("headless-deferral-split", false)).toEqual({ fetches: 1, removed: false });
	});

	it("the control: any other Lab page, framed, posts nothing and drops its footer", () => {
		expect(runFooterOf("headless-deferral-split", true)).toEqual({ fetches: 0, removed: true });
	});
});
