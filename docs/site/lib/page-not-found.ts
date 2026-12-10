// What the site does with a 404, kept out of both analytics SDKs.
//
// A dead link used to count as an ordinary page view in PostHog and in Vercel
// Web Analytics, so every crawler guess (/docs/reference/skills/sql-analysis)
// inflated "top pages". app/not-found.tsx now marks its <main> with
// NOT_FOUND_ATTR; both SDKs drop their automatic page view while that marker
// is in the document (PostHog in lib/posthog-loader.ts, Vercel Web Analytics in
// lib/vercel-analytics-filter.ts, its one beforeSend), and PostHog gets one named
// `page_not_found` event with the path instead (capturePageNotFound).
//
// Limit, stated plainly: on a client-side navigation into a dead URL the SDKs
// take their page view before the 404 markup is in the document, so that one
// view still counts. A full load (a crawler, a pasted link, a refresh) is
// filtered, because the server-rendered HTML already carries the marker.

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
