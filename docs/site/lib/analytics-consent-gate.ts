// Anonymous until consent, for the first-party /api/analytics route.
//
// The edge handler in @yonatan-hq/analytics (private; source core/typescript/
// analytics/src/edge.ts, installed copy dist/edge.js) reads the visitor's IP from
// x-forwarded-for or x-real-ip, hashes it into visitor_id, and stamps country from
// x-vercel-ip-country and user_agent from user-agent. It has no switch for "do not".
// So this wrapper removes those request headers before the handler sees them,
// unless the browser said the visitor allowed analytics (`?consent=1`, added by
// analyticsEndpoint() in lib/analytics-consent.ts only after Allow and with no Do Not
// Track or Global Privacy Control signal). A DNT: 1 or Sec-GPC: 1 request header
// also forces the anonymous form, whatever the query says.
//
// What the stored row then holds: country null, user_agent null, and a visitor_id
// that is the hash of the literal "unknown", the same for every anonymous event, so
// it links nothing. Dropping the visitor_id field itself needs a change in the
// package (written up in /tmp/conductor-c458/analytics-package-change-0912.md).
//
// A visitor can add `?consent=1` by hand and get hashed: that only costs them
// privacy, so the flag is not treated as a secret.
//
// Pure functions, no runtime APIs beyond Request and Headers, so the unit test
// (__tests__/analytics-consent-gate.test.ts) runs them directly.

/** Request headers the package reads to identify or place a visitor, and the rest that name one. */
export const IDENTIFYING_HEADERS = [
	"x-forwarded-for",
	"x-real-ip",
	"x-vercel-forwarded-for",
	"x-vercel-ip-country",
	"x-vercel-ip-country-region",
	"x-vercel-ip-city",
	"cf-connecting-ip",
	"forwarded",
	"user-agent",
	// The address the visitor was on, query string included (a search term typed into it).
	"referer",
] as const;

/** ?consent=1 from the browser, and no Do Not Track or Global Privacy Control header on the request. */
export function hasConsent(request: Request): boolean {
	if (request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") return false;
	return new URL(request.url).searchParams.get("consent") === "1";
}

/** Free-text fields that can hold what a visitor typed. They are removed from the body of an anonymous request, and the address fields below lose their query string. */
const SEARCH_TEXT_KEYS = new Set(["query", "q", "search", "searchtext", "search_text", "term"]);

/** Fields that hold a page address. The beacon sends pathname + search, so a search can sit in the query string. */
const ADDRESS_KEYS = new Set(["path", "pathname", "url", "href", "page_url", "location", "referrer", "referer"]);

/**
 * An address without its query string and fragment, keeping only the utm_* campaign tags: the privacy page lists
 * the campaign tag in the anonymous form and the platform ingest lifts utm_campaign from the path. Every other
 * parameter is dropped, so a term typed into any parameter name leaves nothing behind (allowlist, fails closed).
 */
export function anonymousAddress(address: string): string {
	const hash = address.indexOf("#");
	const noFragment = hash < 0 ? address : address.slice(0, hash);
	const mark = noFragment.indexOf("?");
	if (mark < 0) return noFragment;
	const tags = new URLSearchParams();
	for (const [name, value] of new URLSearchParams(noFragment.slice(mark + 1))) {
		if (name.toLowerCase().startsWith("utm_")) tags.append(name, value);
	}
	const kept = tags.toString();
	return kept ? `${noFragment.slice(0, mark)}?${kept}` : noFragment.slice(0, mark);
}

function withoutSearchText(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutSearchText);
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(value)) {
			const name = key.toLowerCase();
			if (SEARCH_TEXT_KEYS.has(name)) continue;
			out[key] = ADDRESS_KEYS.has(name) && typeof inner === "string" ? anonymousAddress(inner) : withoutSearchText(inner);
		}
		return out;
	}
	return value;
}

/** The body an anonymous request may carry: no search text, and nothing at all when it is not JSON (fail closed). */
function anonymousBody(text: string): string {
	if (text === "") return text;
	try {
		return JSON.stringify(withoutSearchText(JSON.parse(text)));
	} catch {
		return "";
	}
}

/** Fields that hold the address of the page a visitor came from. They lose their query string and fragment even with consent. */
const REFERRER_KEYS = new Set(["referrer", "referer"]);

function withoutReferrerQuery(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutReferrerQuery);
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(value)) {
			out[key] = REFERRER_KEYS.has(key.toLowerCase()) && typeof inner === "string" ? anonymousAddress(inner) : withoutReferrerQuery(inner);
		}
		return out;
	}
	return value;
}

/** A consented body with its referrer fields cut; the text itself when it is not JSON or nothing changed. */
function consentedBody(text: string): string {
	try {
		const parsed: unknown = JSON.parse(text);
		const cut = JSON.stringify(withoutReferrerQuery(parsed));
		return cut === JSON.stringify(parsed) ? text : cut;
	} catch {
		return text;
	}
}

/**
 * The request the handler should see: without identifying headers and search text unless consent was given.
 * The package page-view tracker copies document.referrer into its body, so a referrer loses its query string
 * and fragment in every request.
 */
export async function anonymiseRequest(request: Request): Promise<Request> {
	if (hasConsent(request)) {
		if (request.method !== "POST") return request;
		return new Request(request.url, {
			method: request.method,
			headers: request.headers,
			body: consentedBody(await request.text()),
		});
	}
	const headers = new Headers(request.headers);
	for (const name of IDENTIFYING_HEADERS) headers.delete(name);
	return new Request(request.url, {
		method: request.method,
		headers,
		body: anonymousBody(await request.text()),
	});
}

/** Wrap a route handler so it only ever sees an anonymous request until consent. */
export function withConsentGate(handler: (request: Request) => Promise<Response>) {
	return async (request: Request): Promise<Response> => handler(await anonymiseRequest(request));
}
