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

	it("cuts the query string and fragment of the address properties it keeps, and drops the session-entry copies", () => {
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
			$pathname: "/docs",
			$host: "review.test",
		});
		expect(JSON.stringify(out)).not.toMatch(/CURRENT|PREVIOUS|FRAG|\?|#/);
	});

	it("drops $set and $set_once altogether: person properties and the initial values are not on the allowlist", () => {
		const out = anonymousPostHogEvent({
			event: "$pageview",
			properties: {},
			$set: { $current_url: CURRENT, $referrer: PREVIOUS },
			$set_once: { $initial_current_url: CURRENT, $initial_referrer: PREVIOUS },
		});
		expect(out).toEqual({ event: "$pageview", properties: {} });
		expect(JSON.stringify(out)).not.toMatch(/CURRENT|PREVIOUS|FRAG|\?|#/);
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
		const out = anonymousPostHogEvent({ event: "$pageview", properties: { [name]: "PRIVATE", $lib: "web" } });
		expect(out.properties).toEqual({ $lib: "web" });
	});

	it("leaves the allowlisted properties and a domain alone", () => {
		const properties = { $referring_domain: "from.test", $lib: "web", path: "/gone", token: "phc_x", distinct_id: "d1" };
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

	// Direction change on 52c148d8 (Opus: $prev_pageview_pathname carried the e-mail path): the cookieless client keeps an
	// explicit allowlist and drops every other property, whether the SDK sets it today or adds it later. The cookieless
	// client sends only page views and page_not_found (custom captures go only when the visitor allowed analytics).
	describe("the allowlist", () => {
		const SDK_EVENT = {
			event: "$pageview",
			uuid: "u-1",
			timestamp: "2026-12-10T10:00:00.000Z",
			properties: {
				token: "phc_x",
				distinct_id: "d1",
				$current_url: "https://orchestkit.dev/docs?q=CURRENT",
				$pathname: "/docs",
				$host: "orchestkit.dev",
				$referrer: "https://from.test/people/me%40Example.test?q=1",
				$referring_domain: "from.test",
				$prev_pageview_pathname: "/people/me%40example.test",
				$session_id: "s-1",
				$pageview_id: "p-1",
				$browser: "Chrome",
				$os: "Mac OS X",
				$device_type: "Desktop",
				$lib: "web",
				$lib_version: "1.453.1",
				$process_person_profile: false,
				// Not on the list: today's SDK properties and one the SDK may add tomorrow.
				$device_id: "dev-1",
				$window_id: "w-1",
				$insert_id: "i-1",
				$time: 1765360800.1,
				$screen_width: 1440,
				$viewport_width: 1200,
				$timezone: "Asia/Jerusalem",
				$session_entry_url: "https://orchestkit.dev/people/me%40example.test",
				$initial_pathname: "/people/me@example.test",
				$sdk_debug_future_property: "anything",
				$some_future_sdk_property: { nested: "me@example.test" },
				utm_source: "news",
				custom_thing: "kept?",
			},
			$set: { $browser: "Chrome" },
			$set_once: { $initial_referrer: "https://from.test/x?q=1" },
		};

		it("keeps the allowlist, runs the address and path properties through the cleaners, and drops the rest", () => {
			expect(anonymousPostHogEvent(SDK_EVENT)).toEqual({
				event: "$pageview",
				uuid: "u-1",
				timestamp: "2026-12-10T10:00:00.000Z",
				properties: {
					token: "phc_x",
					distinct_id: "d1",
					$current_url: "https://orchestkit.dev/docs",
					$pathname: "/docs",
					$host: "orchestkit.dev",
					$referrer: "https://from.test/people/Example.test",
					$referring_domain: "from.test",
					$prev_pageview_pathname: "/people/example.test",
					$session_id: "s-1",
					$pageview_id: "p-1",
					$browser: "Chrome",
					$os: "Mac OS X",
					$device_type: "Desktop",
					$lib: "web",
					$lib_version: "1.453.1",
					$process_person_profile: false,
				},
			});
		});

		it("drops a property the SDK adds in a version this code has never seen", () => {
			const out = anonymousPostHogEvent({ event: "$pageview", properties: { $current_url: "https://orchestkit.dev/docs", $brand_new_sdk_field: "x", brand_new_plain_field: "y" } });
			expect(Object.keys(out.properties ?? {})).toEqual(["$current_url"]);
		});

		it("the $pageleave of a page the visitor left carries the cleaned previous path", () => {
			const out = anonymousPostHogEvent({ event: "$pageleave", properties: { $pathname: "/people/me@example.test", $prev_pageview_pathname: "/people/me%2540example.test" } });
			expect(out.properties).toEqual({ $pathname: "/people/example.test", $prev_pageview_pathname: "/people/example.test" });
		});
	});
});
