// Browser side of "anonymous until consent": what a first-party beacon carries and
// where it goes, for no choice yet, Decline and Allow.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/posthog-mirror", () => ({ mirrorToPostHog: vi.fn() }));

import { analyticsEndpoint } from "@/lib/analytics-consent";
import { reportSearchPerformed, reportSearchResultClicked, track } from "@/lib/search-beacon";

let sendBeacon: ReturnType<typeof vi.fn>;

async function sent(index = 0) {
	const [url, blob] = sendBeacon.mock.calls[index] as [string, Blob];
	const body = JSON.parse(await blob.text()) as {
		events: { name: string; path: string; properties: Record<string, unknown> }[];
	};
	return { url, event: body.events[0] };
}

function setChoice(value: "accepted" | "declined" | null) {
	if (value) localStorage.setItem("cookie-consent", value);
	else localStorage.removeItem("cookie-consent");
}

describe("first-party beacons are anonymous until Allow", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		document.cookie = "hq_ref=; Max-Age=0; Path=/";
		sendBeacon = vi.fn(() => true);
		Object.defineProperty(navigator, "sendBeacon", {
			value: sendBeacon,
			configurable: true,
			writable: true,
		});
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			sendBeacon(url, new Blob([String(init.body)], { type: "application/json" }));
			return Promise.resolve(new Response(null, { status: 204 }));
		});
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/", search: "?utm_campaign=readme" },
			configurable: true,
			writable: true,
		});
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		setChoice(null);
		document.cookie = "hq_ref=; Max-Age=0; Path=/";
	});

	it.each([null, "declined"] as const)("choice %s: no consent flag on the endpoint", (choice) => {
		setChoice(choice);
		expect(analyticsEndpoint()).toBe("/api/analytics");
		track("install_copied", { host: "claude", surface: "hero" });
		expect(sendBeacon.mock.calls[0][0]).toBe("/api/analytics");
	});

	it("cleans the extra page path on a code copy", async () => {
		setChoice(null);
		track("code_copied", { path: "/people/me%2540example.test" });
		expect((await sent()).event.properties.path).toBe("/people/example.test");
	});

	it("cleans the selected result path as well as its query and fragment", async () => {
		setChoice("declined");
		reportSearchResultClicked({
			query: "people",
			url: "/people/me%40example.test?q=a@b.test#c@d.test",
			position: 0,
			resultType: "page",
			tag: "all",
		});
		expect((await sent()).event.properties.url).toBe("/people/example.test");
	});

	it("accepted: the endpoint carries consent=1", () => {
		setChoice("accepted");
		expect(analyticsEndpoint()).toBe("/api/analytics?consent=1");
		track("install_copied", { host: "claude", surface: "hero" });
		expect(sendBeacon.mock.calls[0][0]).toBe("/api/analytics?consent=1");
	});

	it.each([null, "declined"] as const)(
		"choice %s: the event holds only its name, host, surface and page path",
		async (choice) => {
			setChoice(choice);
			track("install_copied", { host: "claude", surface: "hero" });
			const { event } = await sent();
			expect(event.name).toBe("install_copied");
			expect(event.properties).toEqual({ host: "claude", surface: "hero" });
			expect(event.path).toBe("/");
			expect("utm_campaign" in event.properties).toBe(false);
		},
	);

	it.each([null, "declined"] as const)(
		"choice %s: the first-touch cookie is neither written nor read",
		async (choice) => {
			setChoice(choice);
			track("install_copied", { host: "claude", surface: "hero" });
			expect(document.cookie).not.toMatch(/hq_ref=[^;]+/);
			document.cookie = "hq_ref=stored-campaign; Path=/";
			track("install_copied", { host: "claude", surface: "hero" });
			const { event } = await sent(1);
			expect(event.properties).not.toHaveProperty("utm_campaign");
		},
	);

	// A search put the term in the address (/docs?q=review%20sample). The beacon sends pathname + search, so
	// the term would leave the browser in the Blob body unless the path is cut first.
	it.each([null, "declined"] as const)(
		"choice %s: a search term in the address never reaches the Blob body",
		async (choice) => {
			setChoice(choice);
			Object.defineProperty(window, "location", {
				value: { ...window.location, pathname: "/docs", search: "?q=review%20sample&utm_campaign=readme#review%20sample" },
				configurable: true,
				writable: true,
			});
			track("install_copied", { host: "claude", surface: "hero" });
			const blob = sendBeacon.mock.calls[0][1] as Blob;
			const text = await blob.text();
			expect(text).not.toContain("review");
			const { event } = await sent();
			expect(event.path).toBe("/docs");
		},
	);

	it.each([
		[null, "no-referrer"],
		["declined", "no-referrer"],
		["accepted", undefined],
	] as const)(
		"choice %s: the keepalive fetch carries the request policy %s (accepted keeps the default)",
		async (choice, policy) => {
			setChoice(choice);
			Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true, writable: true });
			const fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
			vi.stubGlobal("fetch", fetched);
			try {
				track("install_copied", { host: "claude", surface: "hero" });
				expect(fetched).toHaveBeenCalledTimes(1);
				const init = (fetched.mock.calls[0] as unknown as [string, RequestInit])[1];
				expect(init.referrerPolicy).toBe(policy);
			} finally {
				vi.unstubAllGlobals();
			}
		},
	);

	it("accepted: the address keeps its query string, as before", async () => {
		setChoice("accepted");
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/docs", search: "?q=review%20sample" },
			configurable: true,
			writable: true,
		});
		track("install_copied", { host: "claude", surface: "hero" });
		const { event } = await sent();
		expect(event.path).toBe("/docs?q=review%20sample");
	});

	it("accepted but Do Not Track is on: the address loses its query string", async () => {
		setChoice("accepted");
		Object.defineProperty(navigator, "doNotTrack", { value: "1", configurable: true });
		try {
			Object.defineProperty(window, "location", {
				value: { ...window.location, pathname: "/docs", search: "?q=review%20sample" },
				configurable: true,
				writable: true,
			});
			track("install_copied", { host: "claude", surface: "hero" });
			const { event } = await sent();
			expect(event.path).toBe("/docs");
		} finally {
			Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
		}
	});

	it("accepted: the campaign is added and stored, as before", async () => {
		setChoice("accepted");
		track("install_copied", { host: "claude", surface: "hero" });
		const { event } = await sent();
		expect(event.properties).toMatchObject({ host: "claude", surface: "hero", utm_campaign: "readme" });
		expect(document.cookie).toContain("hq_ref=readme");
	});

	it.each([null, "declined"] as const)(
		"choice %s: typed search text stays in the browser",
		async (choice) => {
			setChoice(choice);
			reportSearchPerformed({ query: "contact bob@example.com", resultCount: 0, tag: "all" });
			const { event } = await sent();
			expect(event.properties).not.toHaveProperty("query");
			expect(event.properties).toMatchObject({ result_count: 0, tag: "all" });
		},
	);

	it("accepted: the search text is sent, as before", async () => {
		setChoice("accepted");
		reportSearchPerformed({ query: "tavily", resultCount: 4, tag: "all" });
		const { event } = await sent();
		expect(event.properties).toMatchObject({ query: "tavily" });
	});

	// Control: the same assertion must fail on a payload that does carry an identifier.
	it("control: the property checks fail when a campaign or query is present", () => {
		const leaky = { host: "claude", surface: "hero", utm_campaign: "x", query: "q" };
		expect(() => expect(leaky).toEqual({ host: "claude", surface: "hero" })).toThrow();
		expect(() => expect(leaky).not.toHaveProperty("utm_campaign")).toThrow();
	});
});

describe("Do Not Track and Global Privacy Control keep the anonymous form after Allow", () => {
	function setSignal(kind: "dnt" | "gpc" | null) {
		Object.defineProperty(navigator, "doNotTrack", {
			value: kind === "dnt" ? "1" : null,
			configurable: true,
		});
		Object.defineProperty(navigator, "globalPrivacyControl", {
			value: kind === "gpc" ? true : undefined,
			configurable: true,
		});
	}
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		document.cookie = "hq_ref=; Max-Age=0; Path=/";
		sendBeacon = vi.fn(() => true);
		Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true, writable: true });
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			sendBeacon(url, new Blob([String(init.body)], { type: "application/json" }));
			return Promise.resolve(new Response(null, { status: 204 }));
		});
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/", search: "?utm_campaign=readme", protocol: "https:" },
			configurable: true,
			writable: true,
		});
		setChoice("accepted");
	});
	afterEach(() => {
		setSignal(null);
		setChoice(null);
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it.each(["dnt", "gpc"] as const)("%s on, Allow pressed: no consent flag, no campaign, no query", async (kind) => {
		setSignal(kind);
		expect(analyticsEndpoint()).toBe("/api/analytics");
		track("install_copied", { host: "claude", surface: "hero" });
		reportSearchPerformed({ query: "tavily", resultCount: 4, tag: "all" });
		const first = await sent(0);
		const second = await sent(1);
		expect(first.url).toBe("/api/analytics");
		expect(first.event.properties).toEqual({ host: "claude", surface: "hero" });
		expect(second.event.properties).not.toHaveProperty("query");
		expect(document.cookie).not.toMatch(/hq_ref=[^;]+/);
	});

	it("control: with Allow and no signal the full form is sent", async () => {
		setSignal(null);
		expect(analyticsEndpoint()).toBe("/api/analytics?consent=1");
		track("install_copied", { host: "claude", surface: "hero" });
		const { event } = await sent();
		expect(event.properties).toMatchObject({ utm_campaign: "readme" });
	});
});

describe("the hq_ref cookie attributes", () => {
	let cookieWrites: string[];
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		cookieWrites = [];
		Object.defineProperty(document, "cookie", {
			configurable: true,
			get: () => "",
			set: (value: string) => {
				cookieWrites.splice(cookieWrites.length, 0, value);
			},
		});
		Object.defineProperty(navigator, "sendBeacon", { value: vi.fn(() => true), configurable: true, writable: true });
		setChoice("accepted");
	});
	afterEach(() => {
		// Drop the own-property spy so the prototype cookie jar is used again.
		delete (document as unknown as { cookie?: string }).cookie;
		setChoice(null);
		vi.unstubAllEnvs();
	});

	it("https: Max-Age 30 days, Path=/, SameSite=Lax, Secure, no Domain", () => {
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/", search: "?utm_campaign=readme", protocol: "https:" },
			configurable: true,
			writable: true,
		});
		track("install_copied", { host: "claude", surface: "hero" });
		const cookie = cookieWrites.find((w) => w.startsWith("hq_ref="));
		expect(cookie).toBeDefined();
		expect(cookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
		for (const attr of ["Path=/", "SameSite=Lax", "Secure"]) expect(cookie, attr).toContain(attr);
		expect(cookie).not.toMatch(/Domain=/i);
	});

	it("control: over http the Secure attribute is left off (a browser would refuse the cookie)", () => {
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/", search: "?utm_campaign=readme", protocol: "http:" },
			configurable: true,
			writable: true,
		});
		track("install_copied", { host: "claude", surface: "hero" });
		const cookie = cookieWrites.find((w) => w.startsWith("hq_ref="));
		expect(cookie).toBeDefined();
		expect(cookie).not.toContain("Secure");
	});
});
