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

/** The pathname part of an absolute or relative URL, or undefined. */
export function pathnameOf(url: unknown): string | undefined {
	if (typeof url !== "string" || url === "") return undefined;
	try {
		return new URL(url, "https://orchestkit.dev").pathname;
	} catch {
		return undefined;
	}
}

/**
 * True while the 404 page in the document describes `pathname`. The beacon
 * stamps the marker with the dead pathname once it mounts; before that (the
 * server HTML of a full load) the marker is empty and can only describe the
 * URL that was loaded. A marker stamped for another path is a 404 still on
 * screen during a history traversal to a live page (Back, Forward): that page
 * view is real and is kept (Devin review on #5579).
 */
export function isNotFoundPage(pathname?: string): boolean {
	if (typeof document === "undefined") return false;
	const marker = document.querySelector(`[${NOT_FOUND_ATTR}]`);
	if (marker === null) return false;
	const stamped = marker.getAttribute(NOT_FOUND_ATTR) ?? "";
	return stamped === "" || pathname === undefined || stamped === pathname;
}

/** Record which pathname the mounted 404 page describes. */
export function stampNotFoundPath(pathname: string): void {
	if (typeof document === "undefined") return;
	document.querySelector(`[${NOT_FOUND_ATTR}]`)?.setAttribute(NOT_FOUND_ATTR, pathname);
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
	const filter: BeforeSend = (event) => (event.type === "pageview" && isNotFoundPage(pathnameOf(event.url)) ? null : event);
	window.va("beforeSend", filter);
}
