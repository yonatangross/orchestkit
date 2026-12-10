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

/**
 * The text of an error is free text: an anonymous report sends none of it. The error type (TypeError), a short hash of the
 * message for grouping and the stack frames as file:line:column. One function per field, shared by the browser reporter and this
 * gate; each returns its own output unchanged (a cleaned report is cleaned to itself), enforced by
 * __tests__/anonymous-error-report.test.tsx.
 */
const ERROR_TEXT_KEYS = new Set(["message", "stack", "name"]);

/** The error types a report may name. Any other name (a custom class, a thrown object, a name set to text) is sent as Error: error.name text never leaves. */
const ERROR_TYPES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "AggregateError", "DOMException", "ChunkLoadError"]);

export function anonymousErrorType(name: string): string {
	return ERROR_TYPES.has(name) ? name : "Error";
}

const MESSAGE_HASH = /^msg:[0-9a-f]{8}$/;

/**
 * msg: and 32 bits of FNV-1a over the first 10000 characters of the message: the same message groups together, no text
 * leaves. The hash is unsalted: a message from a known template with a low-entropy part (a 6-digit code) can be recovered by
 * enumeration. That is inherent in grouping by hash; the message text itself is never sent.
 */
export function anonymousMessageHash(message: string): string {
	if (MESSAGE_HASH.test(message)) return message;
	let hash = 0x811c9dc5;
	const end = Math.min(message.length, 10000);
	for (let i = 0; i < end; i++) {
		hash = Math.imul(hash ^ message.charCodeAt(i), 0x01000193) >>> 0;
	}
	return `msg:${hash.toString(16).padStart(8, "0")}`;
}

/** The line and column that end a stack frame of either engine grammar. Both numbers are required. */
const FRAME_LOCATION = /:(\d{1,6}):(\d{1,6})$/;
/** A script file name: no @, no %, no path, a script extension. A dotted word that is not a script (rowan.finch) is not one. */
const FRAME_FILE = /^[A-Za-z0-9_][A-Za-z0-9._~-]{0,79}\.(?:m?js|cjs|jsx|tsx?)$/;
/** A frame this function wrote itself: file:line:column. A cleaned stack is cleaned to itself. */
const CLEAN_FRAME = /^[A-Za-z0-9_][A-Za-z0-9._~-]{0,79}\.(?:m?js|cjs|jsx|tsx?):\d{1,6}:\d{1,6}$/;
const MAX_FRAMES = 50;

/**
 * The address part of one stack line, or null when the line is not a frame. A frame is exactly one of two engine shapes:
 * "    at fn (address:line:col)" or "    at address:line:col" (V8), and "fn@address:line:col" (Firefox, Safari), the function
 * name possibly empty. Every other line, the message header ("Report for Rowan.Finch:482913") above all, is not a frame.
 */
function frameAddress(line: string): { address: string; location: string } | null {
	let text = line.trimEnd();
	let paren = false;
	if (/^\s*at\s/.test(text)) {
		text = text.replace(/^\s*at\s+/, "");
		paren = text.endsWith(")");
		if (paren) text = text.slice(0, -1);
	} else {
		const at = text.indexOf("@");
		if (at < 0 || /\s/.test(text.slice(0, at))) return null;
		text = text.slice(at + 1);
	}
	const location = FRAME_LOCATION.exec(text);
	if (!location) return null;
	let address = text.slice(0, location.index);
	if (paren) {
		const open = address.lastIndexOf(" (");
		if (open >= 0) address = address.slice(open + 2);
	}
	return { address, location: location[0] };
}

/**
 * The stack frames of a stack as file:line:column, one per line, at most 50: only lines that are an engine frame (see
 * frameAddress), the file name only (the text after the last slash of the part before the first ? or #), no directory, no
 * query, no fragment, no function name. A frame whose file name is not a plain script name (an e-mail, an escape, a page
 * path) gives nothing. Frames this function wrote are kept as they are. Linear: one pass over at most 20000 characters.
 */
export function anonymousStack(stack: string): string {
	const frames: string[] = [];
	for (const line of stack.slice(0, 20000).split("\n")) {
		if (frames.length >= MAX_FRAMES) break;
		if (CLEAN_FRAME.test(line)) {
			frames.push(line);
			continue;
		}
		const frame = frameAddress(line);
		if (!frame) continue;
		let address = frame.address;
		const mark = address.search(/[?#]/);
		if (mark >= 0) address = address.slice(0, mark);
		const file = address.slice(address.lastIndexOf("/") + 1);
		if (FRAME_FILE.test(file)) frames.push(`${file}${frame.location}`);
	}
	return frames.join("\n");
}

const ERROR_TEXT: Record<string, (text: string) => string> = { message: anonymousMessageHash, stack: anonymousStack, name: anonymousErrorType };

/** Fields that hold a page address. The beacon sends pathname + search, so a search can sit in the query string. */

const ADDRESS_KEYS = new Set(["path", "pathname", "url", "href", "page_url", "location", "referrer", "referer"]);

/** The values an anonymous address may carry in utm_source and in utm_medium (compared in lower case). Any other value is sent as "other". */
const UTM_SOURCES = new Set(["google", "bing", "duckduckgo", "linkedin", "x", "twitter", "facebook", "instagram", "reddit", "hn", "github", "newsletter", "email", "youtube"]);
const UTM_MEDIUMS = new Set(["cpc", "social", "email", "referral", "organic", "newsletter", "display", "video"]);

/**
 * An address without its query string and fragment, keeping only utm_source and utm_medium, each with the first value of the
 * key: a value on the short known list (lower case) stays, any other value, an address, a name or a free word, becomes
 * "other". utm_campaign, utm_content, utm_term and every other key are dropped, so nothing a visitor typed or an address, a
 * note or a free word can ride along. The privacy page states exactly this. One rule for the browser beacon
 * (lib/search-beacon.ts) and for this server gate; a consented request is not touched.
 */
export function anonymousAddress(address: string): string {
	const hash = address.indexOf("#");
	const noFragment = hash < 0 ? address : address.slice(0, hash);
	const mark = noFragment.indexOf("?");
	if (mark < 0) return anonymousPath(noFragment);
	const found = new URLSearchParams(noFragment.slice(mark + 1));
	const kept = new URLSearchParams();
	for (const [key, known] of [["utm_source", UTM_SOURCES], ["utm_medium", UTM_MEDIUMS]] as const) {
		const value = found.get(key);
		if (value !== null) kept.append(key, known.has(value.toLowerCase()) ? value.toLowerCase() : "other");
	}
	const query = kept.toString();
	const path = anonymousPath(noFragment.slice(0, mark));
	return query ? `${path}?${query}` : path;
}

/** The fullwidth and the small commercial at sign: they name the person, and a normalisation (NFKC) turns them into a real @. */
const AT_LOOKALIKE = /[\uFF20\uFE6B]/g;

/**
 * One round of percent-decoding that never gives up: each run of %XX escapes is decoded as a whole when it is valid UTF-8,
 * and when it is not (a truncated sequence a link shortener produced) only its ASCII escapes are decoded, so a malformed
 * escape next to an encoded @ does not hide the @. Text outside the escapes is untouched. Linear.
 */
function decodeOnce(text: string): string {
	return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run.replace(/%([0-7][0-9A-Fa-f])/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
		}
	});
}

/** True when a piece holds a % that is not followed by two hex digits, or a run of escapes that is not valid UTF-8. Linear. */
function hasBadEscape(piece: string): boolean {
	for (let i = piece.indexOf("%"); i >= 0; i = piece.indexOf("%", i + 1)) {
		if (!/^%[0-9A-Fa-f]{2}$/.test(piece.slice(i, i + 3))) return true;
	}
	for (const run of piece.match(/(?:%[0-9A-Fa-f]{2})+/g) ?? []) {
		try {
			decodeURIComponent(run);
		} catch {
			return true;
		}
	}
	return false;
}

/**
 * Out of scope on purpose: spellings no URL parser reads as an at sign (an overlong UTF-8 %C0%80, a legacy %u0040, an HTML
 * &#64;, "me (at) host") and a path parameter after the address (;jsessionid=). They are not deliverable as written.
 */
/** A piece of a path or a token read for a user name: decoded until it stops changing (at most five rounds: a link wrapper or a redirect chain encodes more than once), with the at-sign lookalikes read as @. */
function decodedForAt(piece: string): string | null {
	let decoded = piece;
	for (let round = 0; round < 5; round++) {
		const next = decodeOnce(decoded);
		if (next === decoded) break;
		decoded = next;
	}
	// Still decoding after the last round: it cannot be read for an @ (a link chain encoded it more than five times).
	if (decodeOnce(decoded) !== decoded) return null;
	return decoded.replace(AT_LOOKALIKE, "@");
}

/** What a path segment that does not decode becomes: nothing of it is kept, not its start, not its local part. */
const BAD_SEGMENT = ":bad";

/**
 * One path segment cleaned, and whether a ? or # in it (literal after decoding, so %3F, %23, %253F at any depth) ended the
 * path: what follows such a mark is a query or a fragment and is never kept, this segment's tail and every later segment.
 * Without a mark: what follows the last @ when something stands before it; a segment with no @ and a lone leading @ (the @/
 * alias) are returned as they are. A segment that does not decode is :bad, and it ends the path too: what follows it is not kept.
 */
function cleanSegment(piece: string): { text: string; ended: boolean } {
	if (!/[@%\uFF20\uFE6B]/.test(piece)) return { text: piece, ended: false };
	// A piece whose escapes do not decode (or decode through more than five rounds) cannot be read for an @ or a mark: it is
	// dropped whole. Cutting it at the first % kept a literal e-mail written before it, and its local part when encoded.
	if (piece.includes("%") && hasBadEscape(piece)) return { text: BAD_SEGMENT, ended: true };
	const decoded = decodedForAt(piece);
	if (decoded === null) return { text: BAD_SEGMENT, ended: true };
	const mark = decoded.search(/[?#]/);
	const head = mark >= 0 ? decoded.slice(0, mark) : decoded;
	const at = head.lastIndexOf("@");
	if (at <= 0 && mark < 0) return { text: piece, ended: false };
	// What stays was decoded: a / that came from %2F is written as an escape again, so it cannot become another segment.
	const kept = at > 0 ? head.slice(at + 1) : head;
	return { text: kept.replace(/\//g, "%2F"), ended: mark >= 0 };
}

/** The piece without a user name or a query (see cleanSegment). */
function withoutUser(piece: string): string {
	return cleanSegment(piece).text;
}

/**
 * A path with no user name in it (/people/me@example.test and /people/me%40example.test both become /people/example.test):
 * for the path an anonymous event reports. Each segment is decoded to look for an @, because a path is normally written
 * encoded; a segment with nothing before its @ (the @/ alias, /@scope/pkg) and a segment with no @ are kept as they are.
 */
export function anonymousPath(path: string): string {
	if (!/[@%\uFF20\uFE6B]/.test(path)) return path;
	const out: string[] = [];
	for (const piece of path.split("/")) {
		const segment = cleanSegment(piece);
		out.push(segment.text);
		if (segment.ended) break;
	}
	return out.join("/");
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

/** True when an address carries a query mark or a fragment, empty ones included. */
export function hasQueryOrFragment(address: string): boolean {
	return /[?#]/.test(address);
}

function withoutSearchText(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutSearchText);
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		// A name is an error's name only next to the error's message or stack: the event's name and the search beacon's name stay.
		const errorLike = Object.keys(value).some((k) => ERROR_TEXT_KEYS.has(k.toLowerCase()) && k.toLowerCase() !== "name");
		for (const [key, inner] of Object.entries(value)) {
			const name = key.toLowerCase();
			if (SEARCH_TEXT_KEYS.has(name)) continue;
			const errorText = ERROR_TEXT_KEYS.has(name) && (name !== "name" || errorLike);
			// A value that is not a string under message, stack or an error's name is dropped: only a string can be reduced to a type, a hash or frames.
			if (errorText && inner !== null && typeof inner === "object") continue;
			if (errorText && typeof inner === "string") out[key] = ERROR_TEXT[name](inner);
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
