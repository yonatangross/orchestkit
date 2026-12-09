// Analytics consent store for the docs site (PostHog only).
//
// The key, the values and the event name match the @yonatan-hq/analytics/posthog
// contract (consentKey "cookie-consent", "accepted" | "declined", consentEvent
// "cookie-consent-change"), and lib/posthog-loader.ts follows them, so a choice
// made here takes effect without any extra wiring. A same-tab localStorage write
// emits no "storage" event, which is why every write also dispatches the event.
//
// First-party /api/analytics is anonymous until Allow (analyticsEndpoint below and
// lib/analytics-consent-gate.ts): without an accepted choice an event carries only
// what the browser put in the body (name, host, surface, page path), and the
// server-side route removes the IP, country and user agent before they are
// hashed or stamped. PostHog loads only after Allow.

export const CONSENT_KEY = "cookie-consent";
/** The first-touch campaign cookie (lib/search-beacon.ts writes it, only after Allow). */
export const REF_COOKIE = "hq_ref";
export const CONSENT_EVENT = "cookie-consent-change";

export type AnalyticsConsent = "accepted" | "declined";

// When browser storage is blocked (policy, some private modes) or a write fails,
// the choice is kept in memory for this document so the banner still closes and
// the choice still applies on this page (Codex P2, #5098). The default stays "no
// choice", so nothing loads before an explicit Allow. Once storage fails, memory
// is the source of truth for the rest of the document.
let memoryChoice: AnalyticsConsent | null = null;
let storageFailed = false;

const asChoice = (value: string | null): AnalyticsConsent | null =>
	value === "accepted" || value === "declined" ? value : null;

export function getAnalyticsConsent(): AnalyticsConsent | null {
	if (typeof window === "undefined") return null;
	if (storageFailed) return memoryChoice;
	try {
		return asChoice(localStorage.getItem(CONSENT_KEY));
	} catch {
		storageFailed = true;
		return memoryChoice;
	}
}

/** Store a choice, or clear it with null so the banner asks again. */
/** Delete the first-touch cookie: same name and path it was set with, Max-Age 0. */
export function clearFirstTouchCookie(): void {
	if (typeof document === "undefined") return;
	const secure = window.location.protocol === "https:" ? "; Secure" : "";
	document.cookie = `${REF_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
}

export function setAnalyticsConsent(value: AnalyticsConsent | null): void {
	if (typeof window === "undefined") return;
	memoryChoice = value;
	// Withdrawing (Decline, or clearing the choice) also removes what Allow stored.
	if (value !== "accepted") clearFirstTouchCookie();
	try {
		if (value === null) localStorage.removeItem(CONSENT_KEY);
		else localStorage.setItem(CONSENT_KEY, value);
	} catch {
		// Storage blocked or full: keep the choice in memory, never throw.
		storageFailed = true;
	}
	window.dispatchEvent(new Event(CONSENT_EVENT));
}

/**
 * True when the browser asks not to be tracked: Do Not Track (navigator, window or the
 * old IE property) or Global Privacy Control. Either one keeps first-party events in
 * the anonymous form even after Allow.
 */
export function privacySignalOn(): boolean {
	if (typeof navigator === "undefined") return false;
	const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
	const win = typeof window === "undefined" ? undefined : (window as Window & { doNotTrack?: string });
	return (
		nav.doNotTrack === "1" ||
		win?.doNotTrack === "1" ||
		nav.msDoNotTrack === "1" ||
		nav.globalPrivacyControl === true
	);
}

/** Allow was pressed and no privacy signal overrides it: the only state that sends the full first-party fields. */
export function hasFullConsent(): boolean {
	return getAnalyticsConsent() === "accepted" && !privacySignalOn();
}

/** The first-party endpoint for a beacon sent now. `?consent=1` is added only when hasFullConsent(); without it the server route sends the event anonymously. */
export function analyticsEndpoint(): string {
	return hasFullConsent() ? "/api/analytics?consent=1" : "/api/analytics";
}
