import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";

vi.mock("@/lib/search-beacon", () => ({ track: vi.fn() }));

import { codeRegionBase, createTrackedPre, nodeText } from "@/lib/code-region-name";

/** aria-label of every code region in server-rendered HTML, in document order. */
function regionNames(html: string): string[] {
	const doc = new DOMParser().parseFromString(html, "text/html");
	return [...doc.querySelectorAll("[role=region]")].map((r) => r.getAttribute("aria-label") ?? "");
}

const bash = (text: string) => (
	<code className="language-bash">
		<span className="line">
			<span>{text}</span>
		</span>
	</code>
);

describe("code region names at server render", () => {
	it("gives two identical blocks distinct names in the first HTML", () => {
		const Pre = createTrackedPre();
		// renderToString is the pre-hydration markup: no effect has run.
		const html = renderToString(
			<>
				<Pre>{bash("npm install")}</Pre>
				<Pre>{bash("npm install")}</Pre>
			</>,
		);
		const names = regionNames(html);
		expect(names).toEqual(["Code (bash): npm install", "Code (bash): npm install (2)"]);
		expect(new Set(names).size).toBe(names.length);
	});

	it("never serves the generic name for a block rendered through the page factory", () => {
		const Pre = createTrackedPre();
		const html = renderToString(<Pre>{bash("claude")}</Pre>);
		expect(regionNames(html)).not.toContain("Code");
	});

	it("names a block after its title when it has one", () => {
		const Pre = createTrackedPre();
		const html = renderToString(<Pre {...({ title: "install.sh" } as object)}>{bash("echo hi")}</Pre>);
		expect(regionNames(html)).toEqual(["Code (bash): install.sh"]);
	});

	it("drops the language for plain text blocks and uses the first non-blank line", () => {
		const Pre = createTrackedPre();
		const html = renderToString(
			<Pre>
				<code className="language-text">{"\n\nfirst line\nsecond line"}</code>
			</Pre>,
		);
		expect(regionNames(html)).toEqual(["Code: first line"]);
	});

	it("numbers per page render: a second factory starts again with no ordinal", () => {
		const first = createTrackedPre();
		const second = createTrackedPre();
		const a = renderToString(<>{[first, first].map((P, i) => <P key={i}>{bash("ls")}</P>)}</>);
		const b = renderToString(<>{[second].map((P, i) => <P key={i}>{bash("ls")}</P>)}</>);
		expect(regionNames(a)).toEqual(["Code (bash): ls", "Code (bash): ls (2)"]);
		expect(regionNames(b)).toEqual(["Code (bash): ls"]);
	});

	it("skips an ordinal another block already holds", () => {
		const Pre = createTrackedPre();
		const html = renderToString(
			<>
				<Pre>{bash("x")}</Pre>
				<Pre>{bash("x (2)")}</Pre>
				<Pre>{bash("x")}</Pre>
			</>,
		);
		const names = regionNames(html);
		expect(new Set(names).size).toBe(3);
	});
});

describe("codeRegionBase", () => {
	it("flattens nested token spans to text and caps the length", () => {
		expect(nodeText(bash("a b"))).toBe("a b");
		const long = codeRegionBase(undefined, bash("x".repeat(200)));
		expect(long.length).toBe(80);
		expect(long.endsWith("...")).toBe(true);
	});

	it("falls back to 'block' when the code is empty", () => {
		expect(codeRegionBase(undefined, <code>{"\n"}</code>)).toBe("Code: block");
	});
});
