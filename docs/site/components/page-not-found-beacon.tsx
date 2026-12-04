"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { capturePageNotFound } from "@/lib/posthog-loader";
import { registerVercelNotFoundFilter, stampNotFoundPath } from "@/lib/page-not-found";

/**
 * Mounted by app/not-found.tsx. Reports the dead link to PostHog as
 * `page_not_found` {path} and keeps Vercel Web Analytics from counting it as a
 * normal page view (lib/page-not-found.ts explains both and their limit).
 * It stamps the 404 marker with the pathname it describes, so a page view for
 * another URL (Back or Forward off the 404) is never dropped. One rendered
 * visit is one event: the effect runs once per mount and pathname, so leaving
 * and coming back to the same dead link reports it again.
 * Renders nothing. Development traffic is not reported, like every other beacon.
 */
export function PageNotFoundBeacon(): null {
	const pathname = usePathname();
	useEffect(() => {
		const path = pathname ?? window.location.pathname;
		stampNotFoundPath(path);
		if (process.env.NODE_ENV === "development") return;
		registerVercelNotFoundFilter();
		capturePageNotFound(path);
	}, [pathname]);
	return null;
}
