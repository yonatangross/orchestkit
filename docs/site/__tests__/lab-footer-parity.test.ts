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
	"https://orchestkit.dev/docs?q=x&filter=y#f",
	"https://from.test/",
	"https://from.test",
	"https://demo:sample@from.test/a/b?c=d",
	"android-app://com.example.app/people/me@example.test",
	"",
	"not an address?q=1",
];

const PATHS = ["/lab/x", "/lab/people/me@example.test", "/lab/people/me%40example.test", "/@scope/pkg", "/a%20b/100%"];

describe("the Lab footer page view carries the same referrer and path as the library cleans", () => {
	it.each(REFERRERS)("referrer %j", (referrer) => {
		expect(posted(referrer, "/lab/x").referrer).toBe(anonymousReferrer(referrer));
	});

	it.each(PATHS)("path %j", (pathname) => {
		expect(posted("", pathname).path).toBe(anonymousPath(pathname));
	});

	it("the review's case: a same-origin referrer with an e-mail address in its path", () => {
		expect(posted("https://review.test/people/me@example.test?q=test", "/lab/x").referrer).toBe("https://review.test/people/example.test");
	});
});
