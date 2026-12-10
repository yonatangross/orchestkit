// What the cookieless PostHog client sends for a visitor who has not allowed analytics.
//
// An explicit allowlist: this client sends page views ($pageview, $pageleave) and page_not_found only (custom events are
// captured when the visitor allowed analytics, lib/posthog-loader.ts), and of everything posthog-js puts on them it keeps
// the few properties the dashboard reads, with the address and path ones run through the same cleaners as every other
// anonymous sender. Every other property is dropped, the ones posthog-js 1.453.1 sets today (the device and window ids,
// the screen size, the session-entry and initial copies of the address, the campaign parameters it lifts out of the query
// string) and the ones a later version adds; $set and $set_once are dropped whole. It runs in before_send of the
// cookieless client only; the consented client is not touched.
// Enforced by __tests__/posthog-anonymous.test.ts and __tests__/posthog-anonymous-loader.test.ts.

import { addressWithoutQuery, anonymousPath, anonymousReferrer } from "@/lib/analytics-consent-gate";

/**
 * The properties kept. token and distinct_id are what the ingestion needs to take the event (distinct_id is a random id of
 * this page load: the client keeps nothing); path is page_not_found's own property. The rest is what the web dashboard
 * reads: the page, the host, the referrer and its domain, the previous page, the session, and the coarse browser, system
 * and device. To show something else on the dashboard add its name here, with a test.
 */
const KEPT = new Set([
	"token",
	"distinct_id",
	"path",
	"$current_url",
	"$pathname",
	"$host",
	"$referrer",
	"$referring_domain",
	"$prev_pageview_pathname",
	"$session_id",
	"$pageview_id",
	"$browser",
	"$browser_version",
	"$os",
	"$os_version",
	"$device_type",
	"$lib",
	"$lib_version",
	"$process_person_profile",
]);

/** The kept properties that hold a full address (the origin and a cleaned path, no query, no fragment). */
const ADDRESS = new Set(["$current_url", "$referrer"]);

/** The kept properties that hold a path (cleaned, no query, no fragment). */
const PATH = new Set(["path", "$pathname", "$prev_pageview_pathname"]);

function clean(bag: Record<string, unknown>): Record<string, unknown> {
	let changed = false;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(bag)) {
		if (!KEPT.has(key)) {
			changed = true;
			continue;
		}
		const next =
			typeof value !== "string"
				? value
				: ADDRESS.has(key)
					? anonymousReferrer(value)
					: PATH.has(key)
						? anonymousPath(addressWithoutQuery(value))
						: value;
		if (next !== value) changed = true;
		out[key] = next;
	}
	return changed ? out : bag;
}

type Bag = Record<string, unknown>;

/** A copy of the event with its properties cut down to the allowlist and $set and $set_once removed; the event itself when that changes nothing. */
export function anonymousPostHogEvent<T extends { properties?: Bag; $set?: Bag; $set_once?: Bag }>(event: T): T {
	const out: T = { ...event };
	if (event.properties) out.properties = clean(event.properties);
	delete out.$set;
	delete out.$set_once;
	const same = out.properties === event.properties && !("$set" in event) && !("$set_once" in event);
	return same ? event : out;
}
