// The query string of the page a visitor searched on (/docs?q=x&filter=y) must not leave the browser in a
// request that carries no choice: not in the Referer header and not in document.referrer copied into a page-view
// body. The site keeps its base Referrer-Policy (a response header cannot depend on consent, and a stricter one
// would cut document.referrer after a same-origin navigation for visitors who allowed analytics); every
// anonymous sender sends with fetch keepalive and a request referrerPolicy of no-referrer instead. The beacon
// transports are in referrer-transport.test.ts; the package page-view tracker is covered by the gate in
// analytics-consent-gate.test.ts.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { labFooterScript } from "./helpers/lab-footer-script";

const SITE = resolve(__dirname, "..");
const REFERRING = "https://orchestkit.dev/docs?q=x&filter=y#f";

describe("the site Referrer-Policy", () => {
	it("is the base strict-origin-when-cross-origin on every rule that sets one", async () => {
		const mod = (await import(resolve(SITE, "next.config.mjs"))) as {
			default: { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
		};
		const rules = await mod.default.headers();
		const policies = rules.flatMap((rule) =>
			rule.headers.filter((h) => h.key === "Referrer-Policy").map((h) => h.value),
		);
		expect(policies.length).toBeGreaterThan(0);
		for (const value of policies) expect(value).toBe("strict-origin-when-cross-origin");
	});
});

// The footer script of a generated Lab page, read from the committed copy and run in a sandbox with a fake
// browser: the sandbox is how a browser snippet is run in a test without evaluating it in this process.
function labChromeScript(): string {
	return labFooterScript(readFileSync(resolve(SITE, "public/lab/headless-deferral-split.html"), "utf8"));
}

function runLabScript(withBeacon: boolean) {
	const bodies: string[] = [];
	const beacons: string[] = [];
	const fetches: { url: string; init: Record<string, unknown> }[] = [];
	const self = {};
	const sandbox: Record<string, unknown> = {
		window: { self, top: self },
		document: { referrer: REFERRING, getElementById: () => null },
		location: { hostname: "orchestkit.dev", pathname: "/lab/x" },
		navigator: withBeacon
			? {
					sendBeacon: (_url: string, blob: { text: string }) => {
						beacons.push(blob.text);
						return true;
					},
				}
			: {},
		Blob: class {
			text: string;
			constructor(parts: string[]) {
				this.text = parts.join("");
			}
		},
		fetch: (url: string, init: Record<string, unknown>) => {
			fetches.push({ url, init });
			bodies.push(String(init.body));
			return { catch: () => null };
		},
		JSON,
		Date,
	};
	runInNewContext(labChromeScript(), sandbox);
	return { bodies, beacons, fetches };
}

// The Lab footer posts to /api/analytics without ?consent=1, so it is always an anonymous sender.
describe("the Lab footer page view is anonymous", () => {
	it.each([
		["a browser that has sendBeacon", true],
		["a browser that has no sendBeacon", false],
	])("%s: it never uses sendBeacon, it posts with fetch keepalive and no Referer", (_name, withBeacon) => {
		const { bodies, beacons, fetches } = runLabScript(withBeacon);
		expect(beacons).toHaveLength(0);
		expect(fetches).toHaveLength(1);
		expect(fetches[0].url).toBe("/api/analytics");
		expect(fetches[0].init.keepalive).toBe(true);
		expect(fetches[0].init.referrerPolicy).toBe("no-referrer");
		// No cookie either: a returning visitor still has the analytics cookie of an earlier Allow.
		expect(fetches[0].init.credentials).toBe("omit");
		expect(bodies[0]).not.toContain("q=x");
		expect(bodies[0]).not.toContain("filter");
		expect(JSON.parse(bodies[0]).events[0].referrer).toBe("https://orchestkit.dev/docs");
	});
});
