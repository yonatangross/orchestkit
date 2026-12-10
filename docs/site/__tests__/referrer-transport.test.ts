// What the browser would send as the Referer header, and what body, for the first-party search beacon on a
// same-origin page: anonymous (no choice, Decline, Do Not Track) and accepted, on both transports (sendBeacon and
// the keepalive fetch). The Referer is computed from the two inputs the browser itself uses: the policy of the
// document (the real Referrer-Policy header of next.config.mjs, the same as the base 8ac2f670) and the
// referrerPolicy option the sender passes on the request, which overrides the document policy. sendBeacon takes
// no policy option, so it always follows the document. A wire capture in a real browser is not possible in this
// sandbox: this test pins the options the code passes, not a packet.

import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/posthog-mirror", () => ({ mirrorToPostHog: vi.fn() }));

import { track } from "@/lib/search-beacon";

const ORIGIN = "https://orchestkit.dev";
const PAGE = `${ORIGIN}/entry?q=PREVIOUS&utm_note=TAG`;
/** The base policy of the site before this PR (8ac2f670) and still the base now. */
const BASE_POLICY = "strict-origin-when-cross-origin";

/** The Referer a browser sends from PAGE to the same-origin endpoint under a Referrer-Policy (fragment never sent). */
function refererFor(policy: string | undefined): string | null {
	switch (policy) {
		case "no-referrer":
			return null;
		case "origin":
		case "strict-origin":
			return `${ORIGIN}/`;
		default:
			// strict-origin-when-cross-origin and the browser default: the full address for a same-origin request.
			return PAGE;
	}
}

async function documentPolicy(): Promise<string> {
	const mod = (await import(resolve(__dirname, "..", "next.config.mjs"))) as {
		default: { headers: () => Promise<{ headers: { key: string; value: string }[] }[]> };
	};
	const rules = await mod.default.headers();
	const all = rules.flatMap((r) => r.headers.filter((h) => h.key === "Referrer-Policy").map((h) => h.value));
	return all[0];
}

let beacons: { url: string; blob: Blob }[];
let fetches: { url: string; init: RequestInit }[];

function setChoice(value: "accepted" | "declined" | null) {
	if (value) localStorage.setItem("cookie-consent", value);
	else localStorage.removeItem("cookie-consent");
}

function install(withBeacon: boolean) {
	beacons = [];
	fetches = [];
	Object.defineProperty(navigator, "sendBeacon", {
		value: withBeacon
			? (url: string, blob: Blob) => {
					beacons.push({ url, blob });
					return true;
				}
			: undefined,
		configurable: true,
		writable: true,
	});
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		fetches.push({ url, init });
		return Promise.resolve(new Response(null, { status: 204 }));
	});
}

/** The event of the first request sent, from whichever transport carried it. */
async function beaconBody(): Promise<{ path: string; referrer: string }> {
	const raw = beacons.length > 0 ? await beacons[0].blob.text() : String(fetches[0].init.body);
	return JSON.parse(raw).events[0];
}

describe("same-origin Referer and body of the first-party beacon", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		Object.defineProperty(window, "location", {
			value: { ...window.location, origin: ORIGIN, pathname: "/entry", search: "?q=PREVIOUS&utm_note=TAG", protocol: "https:", hostname: "orchestkit.dev" },
			configurable: true,
			writable: true,
		});
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		setChoice(null);
		Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
	});

	it("the site keeps the base document policy", async () => {
		expect(await documentPolicy()).toBe(BASE_POLICY);
	});

	it.each([
		["no choice yet", null],
		["Decline", "declined"],
	] as const)("%s, with sendBeacon available: it still posts with fetch and no Referer", async (_name, choice) => {
		setChoice(choice);
		install(true);
		track("install_copied", { host: "claude", surface: "hero" });
		expect(beacons).toHaveLength(0);
		expect(fetches).toHaveLength(1);
		expect(fetches[0].init.keepalive).toBe(true);
		expect(fetches[0].init.referrerPolicy).toBe("no-referrer");
		expect(refererFor(fetches[0].init.referrerPolicy as string)).toBeNull();
		const event = await beaconBody();
		expect(event.path).toBe("/entry");
	});

	it.each([
		["no choice yet", null],
		["Decline", "declined"],
	] as const)("%s, with no sendBeacon: the same fetch, the same body", async (_name, choice) => {
		setChoice(choice);
		install(false);
		track("install_copied", { host: "claude", surface: "hero" });
		expect(fetches).toHaveLength(1);
		expect(refererFor(fetches[0].init.referrerPolicy as string)).toBeNull();
		expect((await beaconBody()).path).toBe("/entry");
	});

	it("accepted but Do Not Track is on: anonymous, so fetch with no Referer", async () => {
		setChoice("accepted");
		Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
		install(true);
		track("install_copied", { host: "claude", surface: "hero" });
		expect(beacons).toHaveLength(0);
		expect(refererFor(fetches[0].init.referrerPolicy as string)).toBeNull();
		expect((await beaconBody()).path).toBe("/entry");
	});

	it("accepted but Global Privacy Control is on: anonymous, so fetch with no Referer", async () => {
		setChoice("accepted");
		Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true });
		try {
			install(true);
			track("install_copied", { host: "claude", surface: "hero" });
			expect(beacons).toHaveLength(0);
			expect(refererFor(fetches[0].init.referrerPolicy as string)).toBeNull();
			expect((await beaconBody()).path).toBe("/entry");
		} finally {
			Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
		}
	});

	it("accepted, with sendBeacon: exactly as before, the document policy decides and the full address is sent", async () => {
		setChoice("accepted");
		install(true);
		track("install_copied", { host: "claude", surface: "hero" });
		expect(fetches).toHaveLength(0);
		expect(beacons.filter((b) => b.url === "/api/analytics?consent=1")).not.toHaveLength(0);
		// sendBeacon takes no policy option: the Referer is what the document policy gives.
		expect(refererFor(await documentPolicy())).toBe(PAGE);
		expect((await beaconBody()).path).toBe("/entry?q=PREVIOUS&utm_note=TAG");
	});

	it("accepted, with no sendBeacon: a plain keepalive fetch with no policy of its own, as before", async () => {
		setChoice("accepted");
		install(false);
		track("install_copied", { host: "claude", surface: "hero" });
		expect(fetches).toHaveLength(1);
		expect(fetches[0].url).toBe("/api/analytics?consent=1");
		expect(fetches[0].init.keepalive).toBe(true);
		expect(fetches[0].init.referrerPolicy).toBeUndefined();
		expect(refererFor(await documentPolicy())).toBe(PAGE);
		expect((await beaconBody()).path).toBe("/entry?q=PREVIOUS&utm_note=TAG");
	});
});
