// What the cookieless PostHog client may send for a visitor who has not allowed analytics: no query string and no
// fragment in any address property, and none of the campaign properties the SDK lifts out of the query
// (lib/posthog-anonymous.ts). posthog-js 1.453.1 builds the session-entry properties from the same values, so
// they are cut by the same rule.

import { describe, expect, it } from "vitest";
import { anonymousPostHogEvent } from "@/lib/posthog-anonymous";

const CURRENT = "https://review.test/docs?q=CURRENT#FRAG";
const PREVIOUS = "https://from.test/entry?q=PREVIOUS";

describe("anonymousPostHogEvent", () => {
	it("removes the user name and password of an address property, with its query and fragment", () => {
		const out = anonymousPostHogEvent({
			event: "$pageview",
			properties: { $current_url: "https://demo:sample@review.test/docs?q=CURRENT#F", $referrer: "//me@from.test/entry?q=1" },
		});
		expect(out.properties).toEqual({ $current_url: "https://review.test/docs", $referrer: "//from.test/entry" });
	});

	it("cuts the query string and fragment of the four address properties the review named", () => {
		const event = {
			event: "$pageview",
			properties: {
				$current_url: CURRENT,
				$referrer: PREVIOUS,
				$session_entry_url: CURRENT,
				$session_entry_referrer: PREVIOUS,
				$pathname: "/docs",
				$host: "review.test",
			},
		};
		const out = anonymousPostHogEvent(event);
		expect(out.properties).toEqual({
			$current_url: "https://review.test/docs",
			$referrer: "https://from.test/entry",
			$session_entry_url: "https://review.test/docs",
			$session_entry_referrer: "https://from.test/entry",
			$pathname: "/docs",
			$host: "review.test",
		});
		expect(JSON.stringify(out)).not.toMatch(/CURRENT|PREVIOUS|FRAG|\?|#/);
	});

	it("cuts the same properties inside $set and $set_once (the initial values)", () => {
		const out = anonymousPostHogEvent({
			event: "$pageview",
			properties: {},
			$set: { $current_url: CURRENT, $referrer: PREVIOUS },
			$set_once: { $initial_current_url: CURRENT, $initial_referrer: PREVIOUS },
		});
		expect(JSON.stringify(out)).not.toMatch(/CURRENT|PREVIOUS|FRAG|\?|#/);
		expect(out.$set_once).toEqual({
			$initial_current_url: "https://review.test/docs",
			$initial_referrer: "https://from.test/entry",
		});
	});

	it.each([
		"utm_source",
		"utm_campaign",
		"utm_note",
		"gclid",
		"fbclid",
		"msclkid",
		"$session_entry_utm_source",
		"$session_entry_gclid",
		"$initial_utm_campaign",
	])("drops the campaign property %s, which the SDK lifts out of the query", (name) => {
		const out = anonymousPostHogEvent({ event: "$pageview", properties: { [name]: "PRIVATE", keep: "yes" } });
		expect(out.properties).toEqual({ keep: "yes" });
	});

	it("leaves every other property and a domain alone", () => {
		const properties = { $referring_domain: "from.test", $session_entry_referring_domain: "from.test", $lib: "web", path: "/gone" };
		expect(anonymousPostHogEvent({ event: "page_not_found", properties }).properties).toEqual(properties);
	});

	it("does not change the event it was given", () => {
		const event = { event: "$pageview", properties: { $current_url: CURRENT, utm_source: "x" } };
		anonymousPostHogEvent(event);
		expect(event.properties).toEqual({ $current_url: CURRENT, utm_source: "x" });
	});

	it("returns the same event when nothing needs cutting", () => {
		const event = { event: "$pageview", properties: { $current_url: "https://review.test/docs", $referrer: "" } };
		expect(anonymousPostHogEvent(event)).toBe(event);
	});

	it("passes an event with no properties through", () => {
		expect(anonymousPostHogEvent({ event: "$pageview" })).toEqual({ event: "$pageview" });
	});
});
