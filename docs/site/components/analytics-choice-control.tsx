"use client";

// One-click withdrawal, in the footer of every page that has one. Allow is one
// click in the banner; stopping must be as easy and as visible (EDPB: withdrawal
// as easy as giving consent, through the same kind of interface). It renders only
// while analytics is on: nothing on the server and on the first client pass, so
// there is no hydration mismatch and no flash for visitors who never allowed.
// Pressing it stores "declined": PostHog stops (lib/posthog-loader.ts follows the
// choice event), first-party beacons go back to the anonymous form on the next
// send, and setAnalyticsConsent deletes the hq_ref cookie.

import { useEffect, useState } from "react";
import {
	CONSENT_EVENT,
	CONSENT_KEY,
	getAnalyticsConsent,
	setAnalyticsConsent,
} from "@/lib/analytics-consent";

export function AnalyticsChoiceControl() {
	const [on, setOn] = useState(false);

	useEffect(() => {
		const sync = () => setOn(getAnalyticsConsent() === "accepted");
		const onStorage = (e: StorageEvent) => {
			if (e.key === null || e.key === CONSENT_KEY) sync();
		};
		sync();
		window.addEventListener(CONSENT_EVENT, sync);
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener(CONSENT_EVENT, sync);
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	if (!on) return null;

	return (
		<button
			type="button"
			className="cursor-pointer hover:text-fd-foreground"
			onClick={() => setAnalyticsConsent("declined")}
		>
			Stop analytics
		</button>
	);
}
