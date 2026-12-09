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
] as const;

/** ?consent=1 from the browser, and no Do Not Track or Global Privacy Control header on the request. */
export function hasConsent(request: Request): boolean {
	if (request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") return false;
	return new URL(request.url).searchParams.get("consent") === "1";
}

/** The request the handler should see: the same body, without identifying headers unless consent was given. */
export async function anonymiseRequest(request: Request): Promise<Request> {
	if (hasConsent(request)) return request;
	const headers = new Headers(request.headers);
	for (const name of IDENTIFYING_HEADERS) headers.delete(name);
	return new Request(request.url, {
		method: request.method,
		headers,
		body: await request.text(),
	});
}

/** Wrap a route handler so it only ever sees an anonymous request until consent. */
export function withConsentGate(handler: (request: Request) => Promise<Response>) {
	return async (request: Request): Promise<Response> => handler(await anonymiseRequest(request));
}
