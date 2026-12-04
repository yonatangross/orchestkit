"use client";

import { useEffect } from "react";
import { capturePageNotFound } from "@/lib/posthog-loader";
import { registerVercelNotFoundFilter } from "@/lib/page-not-found";

/**
 * Mounted by app/not-found.tsx. Reports the dead link to PostHog as
 * `page_not_found` {path} and keeps Vercel Web Analytics from counting it as a
 * normal page view (lib/page-not-found.ts explains both and their limit).
 * Renders nothing. Development traffic is not reported, like every other beacon.
 */
export function PageNotFoundBeacon(): null {
	useEffect(() => {
		if (process.env.NODE_ENV === "development") return;
		registerVercelNotFoundFilter();
		capturePageNotFound(window.location.pathname);
	}, []);
	return null;
}
