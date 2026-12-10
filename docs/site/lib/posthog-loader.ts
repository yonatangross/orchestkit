// PostHog loader for the docs site. The ONLY module that loads posthog-js, and
// it does so with a dynamic import(). Which client it starts follows the
// visitor's stored choice (lib/analytics-consent.ts):
//
//   no choice yet  cookieless: memory persistence, no person profiles, replay
//                  off, mirrored events off, no /flags or remote config call,
//                  and every non-pageview SDK feature off (PAGEVIEW_ONLY).
//                  Page views are counted (a dead link sends one
//                  `page_not_found` with its path instead); nothing
//                  is written to cookies, localStorage or sessionStorage, and
//                  no consent flag is set (opt_in and opt_out both write one).
//   "accepted"     the consented client #5098 built: persistent storage,
//                  identified_only person profiles, replay gate, mirrored
//                  events. A cookieless client already running is upgraded in
//                  place: reset({ resetDeviceID: true }) first, so neither the
//                  cookieless distinct_id nor its $device_id reaches persistent
//                  storage and the two phases cannot be matched.
//   "declined"     nothing is imported. A client already running stops
//                  capturing. Decline is how a visitor objects to the
//                  cookieless count (legitimate interest, see /privacy).
//
// Clearing the choice (privacy page reset) after an Allow withdraws consent as
// before; the client stays opted out until the next choice.
//
// Why this is local and not @yonatan-hq/analytics/posthog: that package is
// private, so pull-request CI on this public repo installs a no-op stub in its
// place (.github/workflows/docs.yml). Tests of a stub prove nothing, so the
// gate lives here, where CI and production run the same code. It keeps the
// same contract as the package: key "cookie-consent", values accepted |
// declined, same-tab event "cookie-consent-change".

import type { CaptureResult, PostHog } from "posthog-js";
import {
	type AnalyticsConsent,
	CONSENT_EVENT,
	CONSENT_KEY,
	getAnalyticsConsent,
	privacySignalOn,
} from "@/lib/analytics-consent";
import { isNotFoundPage, pathnameOf } from "@/lib/page-not-found";
import { anonymousPostHogEvent } from "@/lib/posthog-anonymous";

export type PostHogInitOptions = Record<string, unknown>;

/** Persistence once the visitor allows analytics (the SDK default under the 2026-01-30 defaults). */
export const CONSENTED_PERSISTENCE = "localStorage+cookie";

// "cookieless": capturing page views with nothing stored. "consented":
// capturing with consent. "off": loaded but not capturing (declined or withdrawn).
type Mode = "cookieless" | "consented" | "off";

// True from a withdrawal (Decline, or a cleared choice after Allow) until the visitor allows analytics again.
let withdrawn = false;
let guardInstalled = false;

/** Nothing may go to /ingest any more: a withdrawal, a stored Decline, or a privacy signal. */
function ingestBlocked(): boolean {
	return withdrawn || getAnalyticsConsent() === "declined" || privacySignalOn();
}

function isIngestRequest(input: unknown): boolean {
	try {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : String(input);
		const url = new URL(raw, window.location.href);
		// Ours only: another origin's /ingest is not ours to drop.
		return url.origin === window.location.origin && url.pathname.startsWith("/ingest/");
	} catch {
		return false;
	}
}

/**
 * The last step before the network. posthog-js decides in its own code whether to send (its flags request, the queue of
 * events captured while the visitor had allowed analytics, the retry queue), and a Decline that arrives while a request
 * is pending or queued did not stop it in a real browser. So every request to /ingest is checked here, when it is made:
 * after a withdrawal it is answered locally as sent, so the SDK drops it instead of retrying it, and nothing leaves.
 * Only /ingest is touched. Installed once, around whatever fetch and sendBeacon the page has at that moment.
 *
 * ORDER MATTERS: posthog-js copies globalThis.fetch into a module constant when it is first evaluated, and its batch
 * sender calls that copy. So the SDK must be evaluated after this runs, which holds because the dynamic import in load()
 * is the only runtime import of it. A static import anywhere else would evaluate it first and the batch flush after a
 * Decline would go through the unwrapped fetch. Enforced by __tests__/posthog-import-scan.test.ts.
 */
function installIngestGuard(): void {
	if (guardInstalled || typeof window === "undefined") return;
	guardInstalled = true;
	const realFetch = window.fetch;
	if (typeof realFetch === "function") {
		window.fetch = function guardedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
			if (isIngestRequest(input) && ingestBlocked()) {
				return Promise.resolve(new Response('{"status":1}', { status: 200, headers: { "Content-Type": "application/json" } }));
			}
			return realFetch.call(window, input, init);
		};
	}
	const realBeacon = typeof navigator === "undefined" ? undefined : navigator.sendBeacon;
	if (typeof realBeacon === "function") {
		navigator.sendBeacon = function guardedBeacon(url: string | URL, data?: BodyInit | null): boolean {
			if (isIngestRequest(url) && ingestBlocked()) return true;
			return realBeacon.call(navigator, url, data);
		};
	}
}

/**
 * Flush what the withdrawn client had queued (its request queue and its retry queue) through the guard, which answers
 * it as sent: it is discarded, and cannot go out later under a new opt-in (Stop analytics, then Allow again, then leave).
 * posthog-js runs this same method on pagehide. Called after opt_out_capturing, so it captures no `$pageleave`, and
 * after `withdrawn` is set, so the guard is closed. If the SDK renames it, the guard still drops everything sent while
 * withdrawn; only the old queue could then outlive the withdrawal.
 */
function discardPendingEvents(ph: PostHog): void {
	try {
		(ph as unknown as { _handle_unload?: () => void })._handle_unload?.();
	} catch {
		// The SDK changed or the flush threw: nothing more to do here.
	} finally {
		// That method also leaves the SDK in its unloading state, where every later send goes by sendBeacon and carries the
		// page Referer (the query string included, the next opt-in event with it), and the page here stays open. posthog-js
		// leaves that state on pageshow, which it means as "the page is back"; a pageshow that is not persisted touches
		// nothing else (it restarts its retry timer). Enforced by __tests__/posthog-withdrawal.test.ts and the real-Chrome
		// Decline, Change, Allow case.
		window.dispatchEvent(new Event("pageshow"));
	}
}

/** The cookie and the local storage entry posthog-js keeps with an identifier and the addresses of earlier pages. */
const POSTHOG_PERSISTENCE_KEY = /^ph_.+_posthog$/;

/**
 * Remove what an earlier Allow left behind. It rides along on every same-origin request, including the Vercel script
 * downloads, so it is deleted as soon as the visitor has declined or sends a privacy signal. Synchronous, so it runs
 * before the Vercel scripts are injected after hydration.
 */
function clearPostHogStorage(): void {
	if (typeof document === "undefined") return;
	try {
		const host = window.location.hostname;
		for (const part of document.cookie.split(";")) {
			const name = part.split("=")[0].trim();
			if (!POSTHOG_PERSISTENCE_KEY.test(name)) continue;
			const expire = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
			document.cookie = expire;
			// The SDK sets the cookie on the parent domain when the site runs on a subdomain: try every parent (never
			// the last label alone, which is a public suffix).
			const labels = host.split(".");
			for (let i = 0; i < labels.length - 1; i++) {
				const domain = labels.slice(i).join(".");
				document.cookie = `${expire}; domain=${domain}`;
				document.cookie = `${expire}; domain=.${domain}`;
			}
		}
		for (const key of Object.keys(localStorage)) if (POSTHOG_PERSISTENCE_KEY.test(key)) localStorage.removeItem(key);
	} catch {
		// Storage blocked: there is nothing to clear.
	}
}

// True from just before the cookieless client starts until the visitor allows analytics. posthog-js captures the
// first page view inside init(), before `mode` is set, so the rule keys on this flag and not on `mode`.
let anonymousClient = false;

/** before_send: the 404 rule for every client, and the anonymous rule for the cookieless one. */
function beforeSend(event: CaptureResult | null): CaptureResult | null {
	const kept = dropNotFoundPageview(event);
	return kept && anonymousClient ? anonymousPostHogEvent(kept) : kept;
}

/** Drop the automatic $pageview while the 404 page is in the document. */
function dropNotFoundPageview(event: CaptureResult | null): CaptureResult | null {
	if (event && event.event === "$pageview" && isNotFoundPage(pathnameOf(event.properties?.$current_url)))
		return null;
	return event;
}

let client: PostHog | null = null;
// A 404 path that arrived before the SDK finished loading. One rendered visit
// is one call (the beacon's effect), so there is no path-level dedupe: a
// second visit to the same dead link is a second event.
let pendingNotFound: string | null = null;
let loading = false;
let mode: Mode = "off";
let detach: (() => void) | null = null;

const BASE_OPTIONS: PostHogInitOptions = {
	// Same-origin proxy: next.config.mjs rewrites /ingest, and the CSP allows
	// no PostHog host in script-src.
	api_host: "/ingest",
	// The app UI, so in-app links resolve (ingest is eu.i.posthog.com).
	ui_host: "https://eu.posthog.com",
	defaults: "2026-01-30",
	// Honour Do Not Track and Global Privacy Control, before and after Allow. In
	// posthog-js 1.453.1 this one option checks navigator.doNotTrack, msDoNotTrack,
	// window.doNotTrack and navigator.globalPrivacyControl, and a client that sees
	// any of them captures nothing, not even the cookieless page view. The privacy
	// page promises this; lib/analytics-consent.ts privacySignalOn() is the same
	// rule for the first-party beacons.
	respect_dnt: true,
	// Withdrawing consent must also drop the identifying ph_ cookie:
	// opt_out_capturing() disables SDK persistence only when this is set
	// (Codex P2, #5098, reproduced on 1.438.19).
	opt_out_persistence_by_default: true,
	// A dead link is not a page view: the 404 reports `page_not_found` instead
	// (capturePageNotFound below). Set here so the cookieless and the consented
	// client both drop it.
	before_send: beforeSend,
};

// Every SDK feature that would send something other than $pageview before
// consent, turned off. The approval is anonymous page view counts only, so
// $pageleave (time on page) is off too. Allow turns each one back on through
// consentedCapture() below.
const PAGEVIEW_ONLY = {
	autocapture: false,
	rageclick: false,
	capture_exceptions: false,
	capture_heatmaps: false,
	capture_dead_clicks: false,
	// Web vitals (and replay network timing).
	capture_performance: false,
	capture_pageleave: false,
	disable_surveys: true,
} as const;

type PageviewOnlyKey = keyof typeof PAGEVIEW_ONLY;

// What each of those keys is on the consented client when the caller passes
// nothing for it: the SDK default under the 2026-01-30 defaults. `undefined`
// means "follow the project's remote config", which is how #5098 ran them.
const CONSENTED_DEFAULTS: Record<PageviewOnlyKey, unknown> = {
	autocapture: true,
	rageclick: true,
	capture_exceptions: undefined,
	capture_heatmaps: undefined,
	capture_dead_clicks: undefined,
	capture_performance: undefined,
	capture_pageleave: "if_capture_pageview",
	disable_surveys: false,
};

// Applied last, over the caller's options, so nothing the caller passes can
// turn on storage, person profiles, replay or non-pageview events before
// consent.
const COOKIELESS_OVERRIDES: PostHogInitOptions = {
	// sendBeacon takes no referrer policy, so the queue posthog-js flushes on pagehide would carry the page's Referer
	// (the query string included) to /ingest. With the beacon off the SDK uses fetch, and fetch_options sets the
	// request policy to no-referrer (the SDK default is strict-origin). Both are undone on the upgrade after Allow.
	disable_beacon: true,
	fetch_options: { referrerPolicy: "no-referrer" },
	persistence: "memory",
	person_profiles: "never",
	disable_session_recording: true,
	// Capture is on from init. Opting in would write a consent flag to storage.
	opt_out_capturing_by_default: false,
	// No /flags call and no remote config fetch before consent: init() makes
	// both unless this is set, and they carry the in-memory distinct_id and the
	// visitor IP (b136, #5180). The site evaluates no feature flags, and every
	// PAGEVIEW_ONLY feature is set locally above, so nothing here needs them.
	// posthog-js reads this from the init config for the client's whole life
	// (_shouldDisableFlags, 1.438.21): set_config cannot clear it on upgrade.
	advanced_disable_flags: true,
	...PAGEVIEW_ONLY,
};

/**
 * The consented value of every PAGEVIEW_ONLY key: the caller's option when it
 * set one (instrumentation-client.ts sets capture_exceptions), else the SDK
 * default. Split into values to set and keys to unset, because set_config
 * skips undefined values and cannot unset anything by itself.
 */
function consentedCapture(options: PostHogInitOptions): {
	set: PostHogInitOptions;
	unset: PageviewOnlyKey[];
} {
	const set: PostHogInitOptions = {};
	const unset: PageviewOnlyKey[] = [];
	for (const key of Object.keys(PAGEVIEW_ONLY) as PageviewOnlyKey[]) {
		const value = key in options ? options[key] : CONSENTED_DEFAULTS[key];
		if (value === undefined) unset.push(key);
		else set[key] = value;
	}
	return { set, unset };
}

async function load(
	key: string,
	options: PostHogInitOptions,
	onConsentChange?: (capturing: boolean) => void,
): Promise<void> {
	if (loading || client) return;
	// Do Not Track or Global Privacy Control: respect_dnt makes the SDK capture nothing, but a started client still
	// fetches its remote config and its exception script (with the page's Referer) and asks for flags. Not started.
	if (privacySignalOn()) return;
	loading = true;
	try {
		installIngestGuard();
		const { default: posthog } = await import("posthog-js");
		// Read the choice after the download: the visitor may have answered
		// while the chunk was in flight. init() fetches remote config, so a
		// Decline must stop it here; `loading` resets in finally so a later
		// Allow loads again.
		const choice: AnalyticsConsent | null = getAnalyticsConsent();
		if (choice === "declined" || privacySignalOn()) return;
		if (choice === "accepted") {
			anonymousClient = false;
			posthog.init(key, {
				...BASE_OPTIONS,
				// Safety net: capture starts only through the opt-in below.
				opt_out_capturing_by_default: true,
				...options,
			});
			client = posthog;
			// Consent was re-checked just above, with nothing async in between.
			posthog.opt_in_capturing();
			mode = "consented";
			flushPendingNotFound();
			// After the opt-in, never inside init(): posthog-js runs the `loaded`
			// option from inside init(), before this point, so anything that must
			// start only with capture on (the replay gate) starts here.
			onConsentChange?.(true);
			return;
		}
		anonymousClient = true;
		posthog.init(key, { ...BASE_OPTIONS, ...options, ...COOKIELESS_OVERRIDES });
		client = posthog;
		mode = "cookieless";
		flushPendingNotFound();
	} catch {
		// The SDK chunk failed to download (network drop, or a deploy removed an
		// old chunk). Analytics is optional: stay unloaded and quiet, never an
		// unhandled rejection the error reporter would pick up. A later consent
		// event retries, since `loading` resets below (Codex P2, #5098).
	} finally {
		loading = false;
	}
}

/**
 * Start PostHog for this page in the mode the stored choice allows, and keep
 * following the choice: Allow upgrades or loads the consented client, Decline
 * stops capture, clearing the choice after an Allow withdraws it. Call once,
 * from instrumentation-client.ts.
 *
 * `onConsentChange` runs every time consented capture turns on or off: true
 * right after the opt-in (first load or upgrade) and on a re-allow, false on a
 * withdraw. Callers holding their own state, like the replay gate, resync
 * from it. It never fires for the cookieless client.
 */
export function startPostHog(
	key: string | undefined,
	options: PostHogInitOptions,
	onConsentChange?: (capturing: boolean) => void,
): void {
	if (!key || typeof window === "undefined") return;
	const apply = () => {
		const choice = getAnalyticsConsent();
		if (choice === "declined" || privacySignalOn()) clearPostHogStorage();
		if (!client) {
			if (choice !== "declined") void load(key, options, onConsentChange);
			return;
		}
		if (choice === "accepted") {
			if (mode === "consented") return;
			// Upgrade in place. reset() runs while persistence is still memory, so
			// the ids minted for the cookieless count are dropped, never saved.
			// resetDeviceID is required: a bare reset() mints a new distinct_id
			// but keeps $device_id, which would link the two phases.
			client.reset({ resetDeviceID: true });
			// Restore the consented capture set. Keys whose consented value is
			// "follow remote config" are deleted from the live config first; the
			// set_config call below then re-runs each feature's startIfEnabled
			// (posthog-js 1.438.19 set_config). This client was started with
			// advanced_disable_flags, which posthog-js keeps for its lifetime, so
			// it never fetches remote config: those features (and replay, which
			// waits on remote config) start on the next full page load, when the
			// stored "accepted" choice inits the consented client directly. That
			// delay is the price of sending nothing but $pageview before consent.
			const capture = consentedCapture(options);
			const live = client.config as unknown as Record<string, unknown>;
			for (const key of capture.unset) delete live[key];
			client.set_config({
				...capture.set,
				persistence: CONSENTED_PERSISTENCE,
				// A withdrawal switched the flags request off on the live config (below); a client that started consented
				// has no init value to override that, so the re-Allow puts it back. The cookieless client is pinned by
				// its init config and is not affected.
				advanced_disable_flags: false,
				// The SDK transport as it was for the consented client: beacons on, the SDK's own fetch policy.
				disable_beacon: false,
				fetch_options: {},
				// What instrumentation-client.ts passes for the consented client.
				person_profiles: "identified_only",
			});
			anonymousClient = false;
			// A request that failed after the withdrawal sits in the SDK retry queue: flush it into the guard, which is still
			// closed, so it is dropped and not resent under the new opt-in. Not for the cookieless upgrade: nothing was withdrawn.
			if (withdrawn) discardPendingEvents(client);
			withdrawn = false;
			client.opt_in_capturing();
			mode = "consented";
			onConsentChange?.(true);
			return;
		}
		if (mode === "consented") {
			// Withdrawn (Decline or a cleared choice): stop any replay in
			// progress as well as capture.
			client.stopSessionRecording();
			// The SDK fetches its remote config at init and asks for flags when it arrives. A Decline while that is
			// pending must not let the flags request (distinct id, device id) start afterwards: it is read from the
			// config when it is made, so switching it off here stops it.
			// The remote config can also start extension scripts (surveys, dead clicks, web vitals), each a script load that
			// carries the page Referer and that the fetch guard cannot see: the cookieless set switches them off. The
			// re-Allow below restores the consented value of every one of these keys.
			client.set_config({ advanced_disable_flags: true, ...PAGEVIEW_ONLY });
			client.opt_out_capturing();
			mode = "off";
			withdrawn = true;
			discardPendingEvents(client);
			clearPostHogStorage();
			onConsentChange?.(false);
			return;
		}
		if (mode === "cookieless" && choice === "declined") {
			// The objection: stop the anonymous count too.
			client.opt_out_capturing();
			mode = "off";
			withdrawn = true;
			discardPendingEvents(client);
		}
	};
	const onStorage = (e: StorageEvent) => {
		if (e.key === null || e.key === CONSENT_KEY) apply();
	};
	detach?.();
	window.addEventListener(CONSENT_EVENT, apply);
	window.addEventListener("storage", onStorage);
	detach = () => {
		window.removeEventListener(CONSENT_EVENT, apply);
		window.removeEventListener("storage", onStorage);
	};
	apply();
}

/**
 * Stop following the consent choice (removes the window listeners). A page
 * never needs this; tests do, because a test window outlives each module copy.
 */
export function stopPostHog(): void {
	detach?.();
	detach = null;
}

function flushPendingNotFound(): void {
	const path = pendingNotFound;
	pendingNotFound = null;
	if (path !== null) capturePageNotFound(path);
}

/**
 * Report a dead link: one `page_not_found` event with the pathname (never the
 * query string), sent INSTEAD of the page view the SDK would have counted
 * (before_send drops that one). It is allowed before the visitor answers the
 * banner, because it replaces a page view the cookieless client already sends
 * and carries nothing more: no person profile, nothing stored. A declined
 * visitor sends nothing. If the SDK is still downloading, the path waits.
 */
export function capturePageNotFound(path: string): void {
	if (!client) {
		if (getAnalyticsConsent() !== "declined") pendingNotFound = path;
		return;
	}
	if (mode === "off") return;
	client.capture("page_not_found", { path });
}

/**
 * Send one event. A no-op until the visitor has allowed analytics: the
 * cookieless client counts page views only.
 */
export function capturePostHog(name: string, properties?: Record<string, string | number>): void {
	if (mode === "consented") client?.capture(name, properties);
}

/** True once PostHog has loaded with consent and capture is on (the replay gate asks this). */
export function isPostHogLoaded(): boolean {
	return client !== null && mode === "consented";
}
