// beforeSend for Vercel Analytics and Vercel Speed Insights.
//
// Web Analytics can add a referrer to page views and custom events. The browser can also attach a Referer
// header to either sender's request. This filter cannot edit those fields, so it checks the referrer every time.
// Without full consent, drop the event if any address or the route has a query, a fragment or a path the
// anonymous cleaner would change. That includes malformed escapes, encoded delimiters and text before an
// at sign in a segment. Deliberately drop react@19 like name@host, but keep a leading @scope.

import { hasFullConsent } from "@/lib/analytics-consent";
import { anonymousPath, hasQueryOrFragment } from "@/lib/analytics-consent-gate";
import { isNotFoundPage, pathnameOf } from "@/lib/page-not-found";

// Check the original string, including relative URLs. Parsing first could discard a segment the SDK still sends.
function needsCleaning(address: string): boolean {
	return hasQueryOrFragment(address) || anonymousPath(address) !== address;
}

/**
 * Vercel Analytics and Speed Insights events both carry a url; the filter returns the event or null. It is the
 * site's only beforeSend (Vercel keeps one): a dead link is not a page view (lib/page-not-found.ts), and the
 * privacy rule above.
 */
export function vercelBeforeSend<T extends { url: string; type?: string; route?: string }>(event: T): T | null {
	if (event.type === "pageview" && isNotFoundPage(pathnameOf(event.url))) return null;
	if (hasFullConsent()) return event;
	const page = typeof window === "undefined" ? "" : window.location.href;
	const referrer = typeof document === "undefined" ? "" : document.referrer;
	if ([event.url, event.route ?? "", page, referrer].some(needsCleaning)) return null;
	return event;
}
