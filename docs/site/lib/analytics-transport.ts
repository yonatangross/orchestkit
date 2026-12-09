// One transport for every first-party analytics sender (search beacon, web vitals, client errors, page views).
//
// Without full consent (no choice, Decline, Do Not Track, Global Privacy Control) the request is a fetch with
// keepalive and a request referrerPolicy of no-referrer, never sendBeacon: sendBeacon takes no policy option, so it
// would carry the page's Referer, query string included (/docs?q=x), and a response header cannot depend on consent.
// With full consent it is exactly what these senders did before: sendBeacon where there is one, else a plain
// keepalive fetch under the document's own policy. Enforced by __tests__/referrer-transport.test.ts and the sender
// tests (web-vitals-reporter, client-error-reporter).

import { analyticsEndpoint, hasFullConsent } from "@/lib/analytics-consent";

const JSON_HEADERS = { "Content-Type": "application/json" };

/** Send a JSON body to the first-party analytics endpoint. Fail-open: it never throws. */
export function sendAnalytics(body: string, fullConsent: boolean = hasFullConsent()): void {
	try {
		const endpoint = analyticsEndpoint();
		if (!fullConsent) {
			if (typeof fetch !== "function") return;
			void fetch(endpoint, {
				method: "POST",
				headers: JSON_HEADERS,
				body,
				keepalive: true,
				referrerPolicy: "no-referrer",
			}).catch(() => {});
			return;
		}
		if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
			navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" }));
			return;
		}
		void fetch(endpoint, { method: "POST", headers: JSON_HEADERS, body, keepalive: true }).catch(() => {});
	} catch {
		// fail-open: a beacon must never surface an error
	}
}
