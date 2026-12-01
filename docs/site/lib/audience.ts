// Who is reading the home page: a person or a person's agent. Both views are in
// the same prerendered HTML at the same URL (no server branch, no cloaking);
// two attributes on <html> pick what shows. Order of choice:
// ?view= in the URL, then the stored choice, then humans (first visit and
// crawlers). Approved design: round 2 mockup (operator, 2026-12-01).

export type Audience = "humans" | "agents";

export const AUDIENCE_PARAM = "view";
export const AUDIENCE_STORAGE_KEY = "ork:audience";
/** The view whose panel is on screen. */
export const AUDIENCE_ATTR = "data-audience";
/** The side of the toggle that is picked. It leads the panel during the dissolve. */
export const AUDIENCE_PICK_ATTR = "data-audience-pick";

function parseAudience(value: string | null): Audience | null {
	return value === "humans" || value === "agents" ? value : null;
}

export function resolveAudience(search: string, stored: string | null): Audience {
	return (
		parseAudience(new URLSearchParams(search).get(AUDIENCE_PARAM)) ??
		parseAudience(stored) ??
		"humans"
	);
}

/**
 * Inline script for the root layout: sets the attributes before the home page
 * paints, so a returning agent-view reader sees no flash of the humans view.
 * It repeats resolveAudience() in plain JavaScript; __tests__/audience.test.ts
 * runs both on the same inputs.
 */
export function audienceScript(): string {
	const [key, param, attr, pick] = [
		AUDIENCE_STORAGE_KEY,
		AUDIENCE_PARAM,
		AUDIENCE_ATTR,
		AUDIENCE_PICK_ATTR,
	].map((value) => JSON.stringify(value));
	return `(function(){if(location.pathname!=="/")return;function ok(v){return v==="humans"||v==="agents"?v:null}var s=null;try{s=localStorage.getItem(${key})}catch(e){}var v=ok(new URLSearchParams(location.search).get(${param}))||ok(s)||"humans";var d=document.documentElement;d.setAttribute(${attr},v);d.setAttribute(${pick},v)})()`;
}

export function readStoredAudience(): string | null {
	try {
		return window.localStorage.getItem(AUDIENCE_STORAGE_KEY);
	} catch {
		return null;
	}
}

export function storeAudience(view: Audience): void {
	try {
		window.localStorage.setItem(AUDIENCE_STORAGE_KEY, view);
	} catch {
		// Storage blocked: the URL parameter still carries the choice.
	}
}

export function pickAudience(view: Audience): void {
	document.documentElement.setAttribute(AUDIENCE_PICK_ATTR, view);
}

export function showAudience(view: Audience): void {
	document.documentElement.setAttribute(AUDIENCE_ATTR, view);
}

export function pickedAudience(): Audience {
	return parseAudience(document.documentElement.getAttribute(AUDIENCE_PICK_ATTR)) ?? "humans";
}

export function subscribeAudience(onChange: () => void): () => void {
	const observer = new MutationObserver(onChange);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: [AUDIENCE_PICK_ATTR],
	});
	return () => observer.disconnect();
}

/** ?view=agents on the agents view, no parameter on the humans view. Other parameters stay. */
export function audienceUrl(href: string, view: Audience): string {
	const url = new URL(href);
	if (view === "agents") url.searchParams.set(AUDIENCE_PARAM, view);
	else url.searchParams.delete(AUDIENCE_PARAM);
	return `${url.pathname}${url.search}${url.hash}`;
}
