// The Lab footer script is read out of generated HTML with a tolerant pattern: it must follow the closing-tag forms
// the HTML spec allows, such as </script\t\nbar> (CodeQL js/bad-tag-filter, alerts 470 and 471).

import { describe, expect, it } from "vitest";
import { inlineScripts, labFooterScript } from "./helpers/lab-footer-script";

const FOOTER = 'var f=document.getElementById("ork-lab-chrome");';

describe("inlineScripts and labFooterScript", () => {
	it.each([
		["a plain closing tag", `<script>${FOOTER}</script>`],
		["capitals", `<SCRIPT>${FOOTER}</SCRIPT>`],
		["attributes on the opening tag", `<script id="x" type="text/javascript">${FOOTER}</script>`],
		["a space before the closing >", `<script>${FOOTER}</script >`],
		["a tab, a newline and a word before the closing >", `<script>${FOOTER}</script\t\nbar>`],
		["a closing tag with an attribute", `<script>${FOOTER}</script id="x">`],
		["a newline inside the opening tag", `<script\nid="x"\n>${FOOTER}</script>`],
	])("finds the footer script with %s", (_name, html) => {
		expect(labFooterScript(`<html><body><p>hi</p>${html}</body></html>`)).toBe(FOOTER);
	});

	it("returns every inline script in order and skips the text outside them", () => {
		const html = "<p>a</p><script>one()</script><p>b</p><script type='x'>two()</script >";
		expect(inlineScripts(html)).toEqual(["one()", "two()"]);
	});

	it("throws when no script names the footer", () => {
		expect(() => labFooterScript("<script>other()</script>")).toThrow("no Lab footer script");
	});
});
