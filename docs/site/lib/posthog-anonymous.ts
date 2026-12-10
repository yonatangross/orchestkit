// What the cookieless PostHog client sends for a visitor who has not allowed analytics.
//
// posthog-js puts the full address on every page view ($current_url, $referrer) and copies it into the session-entry
// properties ($session_entry_url, $session_entry_referrer; the initial values go in $set_once), and it lifts the
// campaign parameters out of the query (utm_*, gclid, fbclid and the like) into properties of their own. A search in
// the address (/docs?q=x) would ride along in all of them. This removes the query string and the fragment from every
// address property, by the key ending in url or referrer, and drops the campaign properties. It runs in
// before_send of the cookieless client only (lib/posthog-loader.ts); the consented client is not touched.
// Enforced by __tests__/posthog-anonymous.test.ts and __tests__/posthog-anonymous-loader.test.ts.

import { addressWithoutQuery, anonymousPath, withoutUserinfo } from "@/lib/analytics-consent-gate";

/** $current_url, $referrer, $session_entry_url, $session_entry_referrer, $initial_current_url, $initial_referrer. */
const ADDRESS_KEY = /(?:url|referrer)$/;

/** The path properties: $pathname, path and the session-entry and initial copies of the pathname. */
const PATH_KEY = /^(?:(?:\$session_entry_|\$initial_)?\$?pathname|path)$/;

/** The campaign parameters posthog-js 1.453.1 lifts out of the query, with their session-entry and initial copies. */
const CAMPAIGN_KEY =
	/^(?:\$session_entry_|\$initial_)?(?:utm_[a-z_]+|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|li_fat_id|igshid|ttclid|rdt_cid|epik|qclid|sccid|oppref|bfcid|irclid|_kx|gad_source|mc_cid)$/;

/** The bag with its address properties cut and its campaign properties removed, or the same bag when nothing changed. */
function clean(bag: Record<string, unknown>): Record<string, unknown> {
	let changed = false;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(bag)) {
		if (CAMPAIGN_KEY.test(key)) {
			changed = true;
			continue;
		}
		const next =
			ADDRESS_KEY.test(key) && typeof value === "string"
				? withoutUserinfo(addressWithoutQuery(value))
				: PATH_KEY.test(key) && typeof value === "string"
					? anonymousPath(addressWithoutQuery(value))
					: value;
		if (next !== value) changed = true;
		out[key] = next;
	}
	return changed ? out : bag;
}

type Bag = Record<string, unknown>;

/** A copy of the event with its address properties cut and its campaign properties removed; the event itself when nothing needed cutting. */
export function anonymousPostHogEvent<T extends { properties?: Bag; $set?: Bag; $set_once?: Bag }>(event: T): T {
	const out: T = { ...event };
	if (event.properties) out.properties = clean(event.properties);
	if (event.$set) out.$set = clean(event.$set);
	if (event.$set_once) out.$set_once = clean(event.$set_once);
	const same = out.properties === event.properties && out.$set === event.$set && out.$set_once === event.$set_once;
	return same ? event : out;
}
