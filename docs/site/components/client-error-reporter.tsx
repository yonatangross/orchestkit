"use client";

import { useEffect } from "react";
import { hasFullConsent } from "@/lib/analytics-consent";
import { anonymousPath, stripAddressDetails } from "@/lib/analytics-consent-gate";
import { sendAnalytics } from "@/lib/analytics-transport";
import { reloadOnceOnChunkError } from "@/lib/chunk-reload";

// Sovereign client-error beacon. Captures uncaught errors + unhandled promise
// rejections and flushes them through the SAME first-party proxy as
// WebVitalsReporter: POST /api/analytics -> HMAC-sign + enrich -> API
// /api/analytics/ingest. No SaaS, no backend change (AnalyticsIngestEvent.name is
// a free-form str, so name:"error" flows through). Imports ONLY React and POSTs
// same-origin — no HMAC hand-rolled here. Fail-open everywhere; production-only;
// deduped by signature + session-capped so an error loop can never flood ingest.

const PROJECT_ID = "orchestkit";

const MAX_PER_SESSION = 25;
const MESSAGE_MAX = 500;
const STACK_MAX = 2000;
/** How many times its limit the cleaning looks at of an anonymous error text: more would let what stands far behind a long first token reach the body. */
const CLEAN_LOOK_FACTOR = 4;

// Module-scoped per-session counters (reset on full page load, persist across
// client-side navigation) — the idiomatic shape for a beacon volume guard.
let sent = 0;
const seen = new Set<string>();

/**
 * The referring site's origin only. The path and query of a referrer can hold
 * anything (a search, an id, a token), so an error report never carries them.
 */
export function referrerOrigin(referrer: string): string {
	try {
		const origin = new URL(referrer).origin;
		return origin === "null" ? "" : origin;
	} catch {
		return "";
	}
}

type ErrorKind = "onerror" | "unhandledrejection" | "boundary" | "fetch";

function beacon(properties: Record<string, unknown>): void {
	try {
		if (typeof window === "undefined") return;
		if (process.env.NODE_ENV === "development") return;
		if (sent >= MAX_PER_SESSION) return;
		sent += 1;
		const body = JSON.stringify({
			project_id: PROJECT_ID,
			events: [
				{
					name: "error",
					path: hasFullConsent() ? window.location.pathname : anonymousPath(window.location.pathname),
					referrer: referrerOrigin(document.referrer),
					properties,
				},
			],
		});
		sendAnalytics(body);
	} catch {
		// fail-open — a beacon must never surface an error
	}
}

/**
 * At most `limit` characters of `text` for cleaning, without a token the limit cut in half: a URL cut before its @ has
 * nothing left to remove and would keep the start of a user name or password. A loop, not a regex, so it is linear.
 */
function clip(text: string, limit: number): string {
	if (text.length <= limit) return text;
	let end = limit;
	if (!/\s/.test(text[limit])) while (end > 0 && !/\s/.test(text[end - 1])) end--;
	return text.slice(0, end);
}

function signature(message: string, stack: string): string {
	return `${message}|${stack.split("\n")[0] ?? ""}`.slice(0, 200);
}

/**
 * Report a client-side error through the sovereign analytics beacon.
 * Safe to call from catch blocks, error boundaries, or fetch handlers —
 * never throws, deduplicates repeated signatures, and is a no-op in dev.
 */
export function reportClientError(
	error: unknown,
	context?: { kind?: ErrorKind; component?: string },
): void {
	try {
		const err = error instanceof Error ? error : new Error(String(error));
		const sig = signature(err.message, err.stack ?? "");
		if (seen.has(sig)) return; // suppress loops / duplicate signatures
		seen.add(sig);
		// Chromium puts the page address, query string included, in a stack frame and in some messages: without
		// full consent the report carries no query string or fragment of any address.
		const anonymous = !hasFullConsent();
		// The text is cleaned before it is clipped, and without full consent only. A visitor who allowed analytics gets the
		// text as it is, cut to the limit. Otherwise the cleaning looks at four times the limit, whole tokens only
		// (a token cut in half could keep the start of a password), then the limit is kept.
		const keep = (text: string, max: number) => (anonymous ? stripAddressDetails(clip(text, max * CLEAN_LOOK_FACTOR)).slice(0, max) : text.slice(0, max));
		beacon({
			message: keep(err.message, MESSAGE_MAX),
			stack: keep(err.stack ?? "", STACK_MAX),
			name: keep(String(err.name), MESSAGE_MAX),
			kind: context?.kind ?? "boundary",
			component: context?.component ?? null,
		});
	} catch {
		// fail-open
	}
}

/**
 * Mounts global listeners for uncaught errors + unhandled promise rejections
 * and beacons them through the sovereign analytics pipeline. Renders nothing.
 * Mirrors WebVitalsReporter — mount once at the root layout.
 */
export function ClientErrorReporter(): null {
	useEffect(() => {
		// Report first (sendBeacon survives the reload), then recover from a
		// stale deploy's missing chunk with one guarded reload.
		const onError = (e: ErrorEvent) => {
			const error = e.error ?? new Error(e.message);
			reportClientError(error, { kind: "onerror" });
			reloadOnceOnChunkError(error);
		};
		const onRejection = (e: PromiseRejectionEvent) => {
			reportClientError(e.reason, { kind: "unhandledrejection" });
			reloadOnceOnChunkError(e.reason);
		};
		window.addEventListener("error", onError);
		window.addEventListener("unhandledrejection", onRejection);
		return () => {
			window.removeEventListener("error", onError);
			window.removeEventListener("unhandledrejection", onRejection);
		};
	}, []);
	return null;
}
