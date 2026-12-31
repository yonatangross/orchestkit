import { mediaRanges } from "./media-ranges";

function qValue(params: string[]): number {
	for (const param of params) {
		const separator = param.indexOf("=");
		if (separator < 0) continue;
		if (param.slice(0, separator).trim().toLowerCase() !== "q") continue;
		const raw = param.slice(separator + 1).trim();
		if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw)) return 1;
		return Number.parseFloat(raw);
	}
	return 1;
}

// Positive acceptance of HTML. q=0 means the client refuses the type, so it is
// not positive acceptance even when a wildcard elsewhere in the header survives.
export function acceptsHtml(accept: string): boolean {
	for (const [type, ...params] of mediaRanges(accept)) {
		if (type.toLowerCase() === "text/html" && qValue(params) > 0) return true;
	}
	return false;
}

function textSpecificity(params: string[]) {
	let specificity = 0;
	for (const param of params) {
		if (!param) continue;
		const separator = param.indexOf("=");
		if (separator < 0) return null;
		const key = param.slice(0, separator).trim().toLowerCase();
		const value = param.slice(separator + 1).trim();
		if (key === "q") continue;
		if (key !== "charset") return null;
		const charset = (
			value.startsWith('"') && value.endsWith('"')
				? value.slice(1, -1).replace(/\\(.)/g, "$1")
				: value
		).toLowerCase();
		if (charset !== "utf-8" && charset !== "csutf8") return null;
		specificity = 1;
	}
	return specificity;
}

// Match the most specific range first. Among equally specific ranges take
// the highest weight. Wildcards alone never opt a client into Markdown.
export function markdownAccept(
	accept: string,
): "accepted" | "rejected" | "unspecified" {
	let markdown = -1;
	let html = -1;
	let markdownSpecificity = -1;
	let htmlSpecificity = -1;
	for (const [type, ...params] of mediaRanges(accept)) {
		const media = type.toLowerCase();
		const specificity = textSpecificity(params);
		if (specificity === null) continue;
		const weight = qValue(params);
		if (media === "text/markdown") {
			if (specificity < markdownSpecificity) continue;
			markdown = specificity > markdownSpecificity ? weight : Math.max(markdown, weight);
			markdownSpecificity = specificity;
		} else if (media === "text/html" || media === "text/*" || media === "*/*") {
			// Each range has two ranks, with and without a matching charset.
			const rank = (media === "text/html" ? 4 : media === "text/*" ? 2 : 0) + specificity;
			if (rank < htmlSpecificity) continue;
			html = rank > htmlSpecificity ? weight : Math.max(html, weight);
			htmlSpecificity = rank;
		}
	}
	if (markdown < 0) return "unspecified";
	// "rejected" means the client refuses Markdown. A client that only prefers
	// HTML has not refused it, so the bot fallback must still apply.
	if (markdown === 0) return "rejected";
	return markdown >= html ? "accepted" : "unspecified";
}
