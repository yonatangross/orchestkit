import { Children, type ComponentProps, isValidElement, type ReactNode } from "react";
import { TrackedCodeBlock } from "@/components/tracked-code-block";

/**
 * Server-side names for the docs code regions. fumadocs 16 renders each code
 * viewport as a focusable region, and a page of code blocks must not be a row
 * of regions with one name (axe landmark-unique). The name is computed from
 * the block's own props during the MDX render, so the HTML a reader or a
 * screen reader gets before hydration already carries it.
 *
 * No "use client" here: the per-page counter lives in the server render. The
 * client component only receives the finished name as a prop.
 */

const LANGUAGE_RE = /(?:^|\s)language-([\w#+.-]+)/;
/** Fence languages that say nothing a reader needs to hear. */
const PLAIN_LANGUAGES = new Set(["plaintext", "text", "txt"]);
const MAX_NAME = 80;

/** All the text inside a React node tree, in document order. */
export function nodeText(node: ReactNode): string {
	if (node == null || typeof node === "boolean") return "";
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(nodeText).join("");
	if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
	return "";
}

/** The `language-<lang>` class the first element carrying one has, if any. */
function languageOf(node: ReactNode): string | undefined {
	for (const child of Children.toArray(node)) {
		if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) continue;
		const lang = child.props.className?.match(LANGUAGE_RE)?.[1] ?? languageOf(child.props.children);
		if (lang) return lang;
	}
	return undefined;
}

/**
 * "Code (bash): <title>" or "Code (bash): <first line>". Plain text blocks drop
 * the parenthesis: "Code: <first line>". Not yet unique on the page.
 */
export function codeRegionBase(title: unknown, children: ReactNode): string {
	const caption = typeof title === "string" ? title.trim() : "";
	const first = nodeText(children)
		.split("\n")
		.find((line) => line.trim())
		?.trim();
	const lang = languageOf(children);
	const label = lang && !PLAIN_LANGUAGES.has(lang.toLowerCase()) ? `Code (${lang})` : "Code";
	const base = `${label}: ${caption || first || "block"}`.replace(/\s+/g, " ");
	return base.length > MAX_NAME ? `${base.slice(0, MAX_NAME - 3)}...` : base;
}

/**
 * One `pre` for one page render. Each call to this factory owns its own
 * counter, so call it inside the page function, never at module scope: a
 * module-level counter would number blocks across requests.
 */
export function createTrackedPre() {
	const taken = new Set<string>();
	return function RegionNamedPre({ children, ...props }: ComponentProps<"pre">) {
		const base = codeRegionBase((props as { title?: unknown }).title, children);
		let name = base;
		for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
		taken.add(name);
		return (
			<TrackedCodeBlock {...props} regionName={name}>
				{children}
			</TrackedCodeBlock>
		);
	};
}
