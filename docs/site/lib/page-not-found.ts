// What the site does with a 404, kept out of both analytics SDKs.
//
// A dead link used to count as an ordinary page view in PostHog and in Vercel
// Web Analytics, so every crawler guess (/docs/reference/skills/sql-analysis)
// inflated "top pages". app/not-found.tsx now marks its <main> with
// NOT_FOUND_ATTR; both SDKs drop their automatic page view while that marker
// is in the document, and PostHog gets one named `page_not_found` event with
// the path instead (lib/posthog-loader.ts, capturePageNotFound).
//
// Limit, stated plainly: on a client-side navigation into a dead URL the SDKs
// take their page view before the 404 markup is in the document, so that one
// view still counts. A full load (a crawler, a pasted link, a refresh) is
// filtered, because the server-rendered HTML already carries the marker.

import type { BeforeSend } from "@vercel/analytics";

export const NOT_FOUND_ATTR = "data-page-not-found";

/** True while the 404 page is the one in the document. */
export function isNotFoundPage(): boolean {
	return typeof document !== "undefined" && document.querySelector(`[${NOT_FOUND_ATTR}]`) !== null;
}

let vercelFilterRegistered = false;

/**
 * Tell Vercel Web Analytics not to count the 404 as a page view. HQAnalytics
 * (a private package) mounts <Analytics/> without a beforeSend prop, so this
 * uses the script's own `window.va("beforeSend", fn)` queue. The queue stub is
 * the one @vercel/analytics creates in initQueue(): this effect runs before
 * the <Analytics/> effect (the page is earlier in the tree), so the stub must
 * exist first, and the real script drains the queue when it loads.
 * Idempotent; custom events pass through untouched.
 */
export function registerVercelNotFoundFilter(): void {
	if (typeof window === "undefined" || vercelFilterRegistered) return;
	vercelFilterRegistered = true;
	if (!window.va) {
		window.va = function a(...params: unknown[]) {
			if (!window.vaq) window.vaq = [];
			window.vaq.push(params as [string, unknown?]);
		} as NonNullable<Window["va"]>;
	}
	const filter: BeforeSend = (event) => (event.type === "pageview" && isNotFoundPage() ? null : event);
	window.va("beforeSend", filter);
}
