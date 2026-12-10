"use client";

// The site's own page-view tracker. It replaces the one inside @yonatan-hq/analytics HQAnalytics, which copies
// document.referrer into its body and sends with sendBeacon. Same shape (pathname only, a batch every 5 s, a flush
// when the page is hidden or left, project_id on the batch); the differences are the two privacy ones: the send goes
// through the one transport (lib/analytics-transport.ts), and without full consent the referrer carries no query string
// and no fragment. Enforced by __tests__/page-view-tracker.test.tsx.

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { hasFullConsent } from "@/lib/analytics-consent";
import { addressWithoutQuery, anonymousPath } from "@/lib/analytics-consent-gate";
import { sendAnalytics } from "@/lib/analytics-transport";

const FLUSH_INTERVAL_MS = 5000;
/** The endpoint the package tracker always used, in every consent state (no consent flag: consented unchanged). */
const PAGE_VIEW_ENDPOINT = "/api/analytics";

type PageView = { name: "page_view"; path: string; referrer: string; timestamp: string };

export function PageViewTracker({ projectId }: { projectId: string }) {
	const pathname = usePathname();
	const queueRef = useRef<PageView[]>([]);

	const flush = useCallback(() => {
		const queued = queueRef.current.splice(0);
		if (queued.length === 0) return;
		// An entry queued while the visitor had allowed analytics keeps its full referrer only if they still have at
		// the moment of the flush; after Decline or a privacy signal it is cut like an anonymous one.
		const fullConsent = hasFullConsent();
		const events = fullConsent ? queued : queued.map((e) => ({ ...e, path: anonymousPath(e.path), referrer: addressWithoutQuery(e.referrer) }));
		sendAnalytics(JSON.stringify({ project_id: projectId, events }), fullConsent, PAGE_VIEW_ENDPOINT);
	}, [projectId]);

	useEffect(() => {
		const referrer = typeof document === "undefined" ? "" : document.referrer;
		queueRef.current.push({
			name: "page_view",
			path: hasFullConsent() ? pathname : anonymousPath(pathname),
			referrer: hasFullConsent() ? referrer : addressWithoutQuery(referrer),
			timestamp: new Date().toISOString(),
		});
	}, [pathname]);

	useEffect(() => {
		const interval = setInterval(flush, FLUSH_INTERVAL_MS);
		const onHidden = () => {
			if (document.visibilityState === "hidden") flush();
		};
		document.addEventListener("visibilitychange", onHidden);
		window.addEventListener("pagehide", flush);
		return () => {
			clearInterval(interval);
			document.removeEventListener("visibilitychange", onHidden);
			window.removeEventListener("pagehide", flush);
			flush();
		};
	}, [flush]);

	return null;
}
