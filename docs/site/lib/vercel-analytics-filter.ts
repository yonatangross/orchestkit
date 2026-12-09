// beforeSend for Vercel Analytics and Vercel Speed Insights.
//
// Both senders add the referrer themselves (r= in the page-view request) and the browser sends the page's own
// Referer header with their request; neither can be edited from beforeSend, which sees only the event address.
// So for a visitor who has not allowed analytics (no choice, Decline, Do Not Track, Global Privacy Control) the event
// is dropped whenever the page address, the event address or the referrer carries a query string or a fragment
// (/docs?q=x), and sent as it is when none does. After Allow nothing changes.
//
// The price: anonymous visits that arrive from, or sit on, an address with a query are not counted by Vercel until
// the visitor allows analytics. The first-party and PostHog counts are unaffected (they send a clean address).
// The referrer check is on every event, not only the first page view (Vercel adds r= only to that one, and only for
// a cross-origin referrer), so a query in the address the visitor landed from drops every anonymous Vercel event for
// that page load, even after the address in the bar is clean. Safe, and it loses more counts than the first page view.

import { hasFullConsent } from "@/lib/analytics-consent";
import { hasQueryOrFragment } from "@/lib/analytics-consent-gate";
import { isNotFoundPage, pathnameOf } from "@/lib/page-not-found";

/**
 * Vercel Analytics and Speed Insights events both carry a url; the filter returns the event or null. It is the
 * site's only beforeSend (Vercel keeps one): a dead link is not a page view (lib/page-not-found.ts), and the
 * privacy rule above.
 */
export function vercelBeforeSend<T extends { url: string; type?: string }>(event: T): T | null {
	if (event.type === "pageview" && isNotFoundPage(pathnameOf(event.url))) return null;
	if (hasFullConsent()) return event;
	const page = typeof window === "undefined" ? "" : window.location.href;
	const referrer = typeof document === "undefined" ? "" : document.referrer;
	if (hasQueryOrFragment(event.url) || hasQueryOrFragment(page) || hasQueryOrFragment(referrer)) return null;
	return event;
}
