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

/** The text of an error: free text that can hold an address, cleaned like the text the browser sends (stripAddressDetails). */
const ERROR_TEXT_KEYS = new Set(["message", "stack", "name"]);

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
	if (mark < 0) return anonymousPath(noFragment);
	const found = new URLSearchParams(noFragment.slice(mark + 1));
	const kept = new URLSearchParams();
	for (const key of CAMPAIGN_KEYS) {
		const value = found.get(key);
		if (value !== null && CAMPAIGN_SLUG.test(value)) kept.append(key, value);
	}
	const query = kept.toString();
	const path = anonymousPath(noFragment.slice(0, mark));
	return query ? `${path}?${query}` : path;
}

/**
 * A path with no user name in it (/people/me@example.test and /people/me%40example.test both become /people/example.test):
 * for the path an anonymous event reports. Each segment is decoded to look for an @, because a path is normally written
 * encoded; a segment with nothing before its @ (the @/ alias, /@scope/pkg) and a segment with no @ are kept as they are.
 */
export function anonymousPath(path: string): string {
	if (!path.includes("@") && !/%(?:25)*40/i.test(path)) return path;
	return path
		.split("/")
		.map((segment) => {
			// Decoded until it stops changing, at most five rounds: a link wrapper or a redirect chain encodes more than once.
			let decoded = segment;
			for (let round = 0; round < 5; round++) {
				let next: string;
				try {
					next = decodeURIComponent(decoded);
				} catch {
					break; // A malformed escape: look at the segment as it is.
				}
				if (next === decoded) break;
				decoded = next;
			}
			const at = decoded.lastIndexOf("@");
			return at > 0 ? decoded.slice(at + 1) : segment;
		})
		.join("/");
}

/**
 * A referrer the way an anonymous page view sends it: its origin and its path without a user name, with no query string and
 * no fragment. What cannot be read as an address is cut at its first ? or # and cleaned as a path.
 */
export function anonymousReferrer(referrer: string): string {
	try {
		const url = new URL(referrer);
		if (url.origin !== "null") return `${url.origin}${anonymousPath(url.pathname)}`;
	} catch {
		// Not an absolute address: fall through.
	}
	return anonymousPath(addressWithoutQuery(referrer));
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

/**
 * The text of a token without the user and password of any URL or bare user@host in it. A run is the text between two
 * slashes (or the token's ends); a run that holds an @ loses everything up to its LAST @ when something stands before it
 * (demo:sample@host, user@host, demo:p@SECRET@host), and keeps a lone leading @ (the @/ alias). One pass.
 */
export function withoutUserinfo(head: string): string {
	let out = "";
	let runStart = 0;
	let lastAt = -1;
	for (let i = 0; i <= head.length; i++) {
		const end = i === head.length;
		if (!end && head[i] === "@") lastAt = i;
		if (end || head[i] === "/") {
			out += lastAt > runStart ? head.slice(lastAt + 1, i + (end ? 0 : 1)) : head.slice(runStart, i + (end ? 0 : 1));
			runStart = i + 1;
			lastAt = -1;
		}
	}
	return out;
}

/**
 * What a redacted value is called while the text is being worked on: a marker with no punctuation in it, so the address cut
 * cannot mistake the closing bracket of a visible "[redacted]" for wrapping punctuation and keep it (why?value=<secret> gave
 * why]). It becomes "[redacted]" as the last step of stripAddressDetails.
 */
const REDACTED = "\u0001redacted\u0001";
const REDACTED_TEXT = "[redacted]";

/** Well-known secret prefixes (GitHub, GitLab, npm, OpenAI-style, Slack) with at least 16 token characters, and AWS access key ids, not inside a longer word. */
const PREFIXED_SECRET = /(?<![A-Za-z0-9])(?:(?:ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|npm_|sk-|sk_live_|sk_test_|glpat-|xox[baprs]-)[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})/g;

/** The words that make a name a credential name: token, key, secret, password, auth, session. A name is split on _ and - and at camelCase. */
const KEY_PARTS = new Set(["token", "key", "secret", "password", "passwd", "pwd", "auth", "authorization", "credential", "credentials", "apikey", "session", "sessionid"]);

/** The authentication schemes whose credential follows them. */
const AUTH_SCHEMES = new Set(["bearer", "basic", "digest", "negotiate", "token"]);

/** What a Bearer or Basic credential looks like: eight or more base64 or token characters. */
const CREDENTIAL_LIKE = /^[A-Za-z0-9+/=._~-]{8,}$/;

const NAME_CHAR = /[A-Za-z0-9_-]/;

/** A JSON pair: "name": then a quoted value (spaces and escaped quotes allowed) or a bare scalar, not an object or an array. */
const JSON_PAIR = /("([A-Za-z0-9_-]{1,40})"\s*:\s*)(?:"(?:[^"\\]|\\.)*"|[^\s,}\]"{[][^\s,}\]"]*)/g;

/** The text with the value of every JSON pair whose name is a credential name replaced: {"password": "two words"} gives {"password": "[redacted]"}. */
function redactJson(text: string): string {
	return text.replace(JSON_PAIR, (match, prefix: string, key: string) => (isKeyName(key) ? `${prefix}"${REDACTED}"` : match));
}

/** The start of an Authorization or Proxy-Authorization header written with no space after the colon. */
const FUSED_HEADER = /^(?:proxy-)?authorization:/;

function isKeyName(word: string): boolean {
	// camelCase is split too (accessToken is access and token); a name is at most 40 characters here.
	for (const part of word.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]/)) if (KEY_PARTS.has(part)) return true;
	return false;
}

/**
 * The token with the value of every name=value, name:value, "name":"value" assignment whose name is a credential name
 * replaced (token=abc, api_key=x, {"secret":"y"}). The name is read back at most 40 characters from the separator and the
 * value runs to a space, comma, semicolon, ampersand, quote or closing bracket, so one pass over the token is enough.
 */
function redactAssignments(token: string): string {
	let out = "";
	let from = 0;
	for (let i = 0; i < token.length; i++) {
		const c = token[i];
		if (c !== "=" && c !== ":") continue;
		let end = i;
		if (end > 0 && (token[end - 1] === '"' || token[end - 1] === "'")) end--;
		let start = end;
		while (start > 0 && end - start < 40 && NAME_CHAR.test(token[start - 1])) start--;
		if (start === end || !isKeyName(token.slice(start, end))) continue;
		let value = i + 1;
		if (token[value] === '"' || token[value] === "'") value++;
		// The value is an object or an array: its own pairs are looked at, not the brace.
		if (token[value] === "{" || token[value] === "[") continue;
		let stop = value;
		while (stop < token.length && !" \t,;&\"'}]>)".includes(token[stop])) stop++;
		if (stop === value) continue;
		out += token.slice(from, value) + REDACTED;
		from = stop;
		i = stop - 1;
	}
	return from === 0 ? token : out + token.slice(from);
}

/**
 * Redacts credential-shaped text token by token, handing each token to `next` (the address cut) first. An Authorization
 * header loses its credential (Authorization: Bearer x gives Authorization: Bearer [redacted]); a Bearer or Basic word
 * followed by a credential-like token loses that token; a credential name ending in : (password: x) loses the next token;
 * a name=value assignment loses its value. A bare word such as bearer or basic with an ordinary word after it is not touched.
 */
function redactCredentials(text: string, next: (token: string) => string): string {
	let pending: "none" | "scheme" | "credential" | "maybe" | "value" = "none";
	return text.replace(/\S+/g, (token) => {
		const wrapping = trailingWrapping(token);
		const core = token.slice(0, token.length - wrapping.length);
		let start = 0;
		while (start < core.length && "(\"'[{<".includes(core[start])) start++;
		const word = core.slice(start);
		const lower = word.toLowerCase();
		const state = pending;
		pending = "none";
		if (state === "scheme") {
			if (AUTH_SCHEMES.has(lower)) {
				pending = "credential";
				return next(token);
			}
			return core.slice(0, start) + REDACTED + wrapping;
		}
		if (state === "credential" || state === "value") return core.slice(0, start) + REDACTED + wrapping;
		if (state === "maybe" && CREDENTIAL_LIKE.test(word)) return core.slice(0, start) + REDACTED + wrapping;
		const header = FUSED_HEADER.exec(lower);
		if (header && header[0].length < lower.length) {
			// No space after the colon (Authorization:Bearer x): a scheme stays and its credential is the next token; any other value goes.
			const rest = word.slice(header[0].length);
			if (AUTH_SCHEMES.has(rest.toLowerCase())) {
				pending = "credential";
				return next(token);
			}
			return core.slice(0, start) + word.slice(0, header[0].length) + REDACTED + wrapping;
		}
		if (lower === "authorization:" || lower === "proxy-authorization:") pending = "scheme";
		else if (lower === "bearer" || lower === "basic" || lower === "bearer:" || lower === "basic:") pending = "maybe";
		else if (word.endsWith(":") && word.length > 1 && isKeyName(word.slice(0, -1))) pending = "value";
		// Cut first: a query or fragment is gone whole, and only what survives is looked at for name=value assignments.
		return redactAssignments(next(token));
	});
}

/**
 * Free text (an error message, a stack) with every query string and fragment cut. No token is classified as an address:
 * each token (the text up to the next space) is cut at its FIRST ? or #, so a regex, a ratio or a bare word with a mark
 * loses what follows it too. That is an accepted cost: it is debugging detail in an anonymous error report, not product
 * data, and no rule about what an address looks like can be bypassed. The wrapping punctuation at the end of the token
 * and a trailing :line:column are kept, so a stack frame still says where the error was: https://x/docs?q=a:12:5
 * becomes https://x/docs:12:5. The user and password of any URL, and a bare user@ before a host, are removed wherever
 * they stand before the cut. Credential-shaped text is redacted first (see redactCredentials). Linear in the length of the
 * text: one pass over the tokens, one over each token.
 */
export function stripAddressDetails(text: string): string {
	return redactCredentials(redactJson(text.replace(PREFIXED_SECRET, REDACTED)), cutToken).replaceAll(REDACTED, REDACTED_TEXT);
}

function cutToken(token: string): string {
	let mark = -1;
	for (let i = 0; i < token.length; i++) {
		if (token[i] === "?" || token[i] === "#") {
			mark = i;
			break;
		}
	}
	if (mark < 0) return token.includes("@") ? withoutUserinfo(token) : token;
	const wrapping = trailingWrapping(token);
	const body = token.slice(0, token.length - wrapping.length);
	// A source location ends the body: the last 14 characters hold any :line:column (two numbers of up to 6 digits).
	const found = body.slice(-14).match(LOCATION)?.[0] ?? "";
	const location = found && body.length - found.length > mark ? found : "";
	return withoutUserinfo(token.slice(0, mark)) + location + wrapping;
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
			if (typeof inner === "string" && ERROR_TEXT_KEYS.has(name)) out[key] = stripAddressDetails(inner);
			else out[key] = ADDRESS_KEYS.has(name) && typeof inner === "string" ? anonymousAddress(inner) : withoutSearchText(inner);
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
