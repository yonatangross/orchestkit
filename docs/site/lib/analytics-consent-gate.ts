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

/** The only query keys an anonymous address keeps: the three campaign keys the privacy page names. */
const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign"] as const;

/** A short slug: letters, digits, dash and underscore, 1 to 64 characters. Anything else is not a campaign name. */
const CAMPAIGN_SLUG = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * An address without its query string and fragment, keeping only utm_source, utm_medium and utm_campaign, each
 * only when its value is a short slug (the first value of a repeated key). Every other key, and every value that
 * is not a slug, is dropped, so nothing a visitor typed or an address, a note or a free word can ride along. The
 * privacy page states exactly this, and the platform ingest lifts utm_campaign from the path. One allowlist for
 * the browser beacon (lib/search-beacon.ts) and for this server gate.
 */
export function anonymousAddress(address: string): string {
	const hash = address.indexOf("#");
	const noFragment = hash < 0 ? address : address.slice(0, hash);
	const mark = noFragment.indexOf("?");
	if (mark < 0) return noFragment;
	const found = new URLSearchParams(noFragment.slice(mark + 1));
	const kept = new URLSearchParams();
	for (const key of CAMPAIGN_KEYS) {
		const value = found.get(key);
		if (value !== null && CAMPAIGN_SLUG.test(value)) kept.append(key, value);
	}
	const query = kept.toString();
	return query ? `${noFragment.slice(0, mark)}?${query}` : noFragment.slice(0, mark);
}

/** An address without its query string and without its fragment (no campaign tag kept): for senders that need none. */
export function addressWithoutQuery(address: string): string {
	return address.split(/[?#]/)[0];
}

/** Punctuation that wraps an address in prose or in a stack frame and is not part of it: closing brackets, quotes, stops. */
const WRAPPING = new Set([..."\")'\"`]}>.,;\u201d\u2019\u00bb\u203a"]);

/** The wrapping punctuation at the end of a token. A loop, not a regex: a pattern like [...]+$ is quadratic on a long run. */
function trailingWrapping(token: string): string {
	let i = token.length;
	while (i > 0 && WRAPPING.has(token[i - 1])) i--;
	return token.slice(i);
}

/** The trailing :line:column of a stack frame (both numbers; a single :number after a query is data, not a location). */
const LOCATION = /:\d{1,6}:\d{1,6}$/;

/** A dotted host (orchestkit.dev, orchestkit.dev., localhost.test:3000) at the end of the part of a token before a ? or #. */
const DOTTED_HOST = /[A-Za-z0-9-]\.[A-Za-z]{2,}\.?(?::\d{1,5})?$/;

/** A bracketed IPv6 host, with or without a port ([::1], [::1]:8080). It needs a colon, so an index like arr[0] is no host. */
const IPV6_HOST = /\[[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*\](?::\d{1,5})?$/;

/** The user and password of a URL (//demo:sample@host): never part of what an error report may carry. */
const USERINFO = /(:\/\/)[^\s/@?#]*@/;

/** A host ends in a letter, a digit, a dot (a trailing-dot host) or a closing bracket: the host tests only run then. */
const HOST_END = /[A-Za-z0-9.\]]/;

/**
 * Cut one address token from `mark` on, keeping the wrapping punctuation at its end and the :line:column of a stack
 * frame. The token is everything up to the next space, so an apostrophe, a parenthesis or a quote inside the path or
 * the query (Chromium encodes none of them) cannot end it early.
 */
function cutAt(token: string, mark: number): string {
	const wrapping = trailingWrapping(token);
	const body = wrapping ? token.slice(0, token.length - wrapping.length) : token;
	const location = body.match(LOCATION)?.[0] ?? "";
	const address = location ? body.slice(0, body.length - location.length) : body;
	return address.slice(0, Math.min(mark, address.length)) + location + wrapping;
}

/**
 * Free text (an error message, a stack) with the query string and fragment cut from every address in it. A token (the
 * text up to the next space) is an address when ANY of its ? or # marks follows a slash, a dotted host or a bracketed
 * IPv6 host, and the cut is from the token's FIRST mark, so a query that carries another address
 * (x?next=https://h/p?q=a#F) is gone whole. This covers an http(s) address, ./docs?q=x, @/docs?q=x, url=/docs?q=x,
 * orchestkit.dev?q=x and [::1]:8080#x. A mark with nothing after it is left alone (3/4? and and/or?), and so is regex
 * syntax: a ? after ( is a group, and ?$ ends a pattern. A trailing :line:column is kept, so a stack frame still says
 * where the error was: https://x/docs?q=a:12:5 becomes https://x/docs:12:5. The user and password of a URL are always
 * removed. One pass over the tokens and over each token, linear in the length of the text.
 */
export function stripAddressDetails(text: string): string {
	return text.replace(/\S+/g, (raw) => {
		const token = raw.replace(USERINFO, "$1");
		const wrapping = trailingWrapping(token).length;
		const firstSlash = token.indexOf("/");
		let firstMark = -1;
		for (let mark = 0; mark < token.length; mark++) {
			const c = token[mark];
			if (c !== "?" && c !== "#") continue;
			if (token[mark - 1] === "(" || (c === "?" && token[mark + 1] === "$")) continue;
			if (firstMark < 0) firstMark = mark;
			const hostAt = mark > 0 && HOST_END.test(token[mark - 1]);
			const before = hostAt ? token.slice(Math.max(0, mark - 300), mark) : "";
			const addressLike = (firstSlash >= 0 && firstSlash < mark) || (hostAt && (DOTTED_HOST.test(before) || IPV6_HOST.test(before)));
			if (addressLike && mark + 1 < token.length - wrapping) return cutAt(token, firstMark);
		}
		return token;
	});
}

/** True when an address carries a query mark or a fragment, empty ones included. */
export function hasQueryOrFragment(address: string): boolean {
	return /[?#]/.test(address);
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

/**
 * The request the handler should see: without identifying headers, search text and address detail unless consent
 * was given. A request with consent goes through exactly as the browser sent it (Allow sends the full address and
 * the referrer, as before).
 */
export async function anonymiseRequest(request: Request): Promise<Request> {
	if (hasConsent(request)) return request;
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
