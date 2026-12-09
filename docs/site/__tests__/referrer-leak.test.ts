// The query string of the page a visitor searched on (/docs?q=x&filter=y) must not leave the browser through the
// Referer header or through document.referrer copied into a page-view body. Three places send it: the site's own
// Referrer-Policy, the Lab footer script, and the first-party beacon's fetch fallback (the beacon Blob itself is in
// analytics-consent-beacon.test.ts; the package page-view tracker is covered by the gate in
// analytics-consent-gate.test.ts).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SITE = resolve(__dirname, "..");
const REFERRING = "https://orchestkit.dev/docs?q=x&filter=y#f";

describe("the site Referrer-Policy", () => {
	it("is strict-origin on every rule that sets one: origin only, same-origin too", async () => {
		const mod = (await import(resolve(SITE, "next.config.mjs"))) as {
			default: { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
		};
		const rules = await mod.default.headers();
		const policies = rules.flatMap((rule) =>
			rule.headers.filter((h) => h.key === "Referrer-Policy").map((h) => h.value),
		);
		expect(policies.length).toBeGreaterThan(0);
		for (const value of policies) expect(value).toBe("strict-origin");
	});
});

// The footer script of a generated Lab page, read from the committed copy and run in a sandbox with a fake
// browser: the sandbox is how a browser snippet is run in a test without evaluating it in this process.
function labChromeScript(): string {
	const html = readFileSync(resolve(SITE, "public/lab/headless-deferral-split.html"), "utf8");
	const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((m) => m[1]);
	const found = scripts.find((s) => s.includes("ork-lab-chrome"));
	if (!found) throw new Error("no Lab footer script in the generated page");
	return found;
}

function runLabScript(withBeacon: boolean) {
	const bodies: string[] = [];
	const fetches: { url: string; init: Record<string, unknown> }[] = [];
	const self = {};
	const sandbox: Record<string, unknown> = {
		window: { self, top: self },
		document: { referrer: REFERRING, getElementById: () => null },
		location: { hostname: "orchestkit.dev", pathname: "/lab/x" },
		navigator: withBeacon
			? { sendBeacon: (_url: string, blob: { text: string }) => bodies.push(blob.text) }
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
	sandbox.window = { self, top: self };
	runInNewContext(labChromeScript(), sandbox);
	return { bodies, fetches };
}

describe("the Lab footer page view", () => {
	it("sends the referrer without its query string or fragment (beacon)", () => {
		const { bodies } = runLabScript(true);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).not.toContain("q=x");
		expect(bodies[0]).not.toContain("filter");
		expect(JSON.parse(bodies[0]).events[0].referrer).toBe("https://orchestkit.dev/docs");
	});

	it("does the same on the fetch fallback, and tells fetch to send no Referer", () => {
		const { bodies, fetches } = runLabScript(false);
		expect(JSON.parse(bodies[0]).events[0].referrer).toBe("https://orchestkit.dev/docs");
		expect(fetches[0].init.referrerPolicy).toBe("no-referrer");
	});
});
