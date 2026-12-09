// Browser side of "anonymous until consent": what a first-party beacon carries and
// where it goes, for no choice yet, Decline and Allow.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/posthog-mirror", () => ({ mirrorToPostHog: vi.fn() }));

import { analyticsEndpoint } from "@/lib/analytics-consent";
import { reportSearchPerformed, track } from "@/lib/search-beacon";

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
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/", search: "?utm_campaign=readme" },
			configurable: true,
			writable: true,
		});
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		setChoice(null);
		document.cookie = "hq_ref=; Max-Age=0; Path=/";
	});

	it.each([null, "declined"] as const)("choice %s: no consent flag on the endpoint", (choice) => {
		setChoice(choice);
		expect(analyticsEndpoint()).toBe("/api/analytics");
		track("install_copied", { host: "claude", surface: "hero" });
		expect(sendBeacon.mock.calls[0][0]).toBe("/api/analytics");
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
			expect(event.path).toBe("/?utm_campaign=readme");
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
