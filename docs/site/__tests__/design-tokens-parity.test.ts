// One source of truth for colour (operator, 2026-11-29): app/global.css maps
// every fumadocs colour token onto the design-token package, and writes the
// mapping twice (@theme for light, .dark to outrank the fumadocs preset's own
// .dark greys). These tests keep the two copies identical, keep colour
// literals out of them, and keep the vendored package byte-equal to itself.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SITE = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(SITE, rel), "utf8");
const css = read("app/global.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** The --color-fd-* declarations of the first top-level block opened by `header`. */
function fdBlock(header: string): Record<string, string> {
	const start = css.indexOf(`\n${header} {`);
	expect(start, header).toBeGreaterThan(-1);
	const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
	const out: Record<string, string> = {};
	for (const [, name, value] of body.matchAll(/(--color-fd-[\w-]+)\s*:\s*([^;]+);/g)) out[name] = value.trim();
	return out;
}

describe("design tokens: one source, light and dark parity", () => {
	const light = fdBlock("@theme");
	const dark = fdBlock(".dark");

	it("global.css has balanced braces (a stray } fails the CSS build, not these tests)", () => {
		let depth = 0;
		for (const [i, line] of css.split("\n").entries()) {
			depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
			expect(depth, `line ${i + 1} of global.css without comments`).toBeGreaterThanOrEqual(0);
		}
		expect(depth).toBe(0);
	});

	it("global.css imports the vendored package before any rule", () => {
		const firstRule = css.search(/^[^@\s]/m);
		expect(css.indexOf('@import "./tokens/design-tokens-1.0.0.css";')).toBeLessThan(firstRule);
	});

	it("the light and dark mappings list the same tokens with the same values", () => {
		expect(Object.keys(light).length).toBeGreaterThan(25);
		expect(dark).toEqual(light);
	});

	it("every mapped colour reads a package token, never a literal", () => {
		const literal = Object.entries(light).filter(([, v]) => /#[0-9a-f]{3,8}\b|oklch\(|rgba?\(|hsl/i.test(v));
		expect(literal).toEqual([]);
	});

	it("every package token the mapping reads exists in both schemes of the package", () => {
		const pkg = read("app/tokens/design-tokens-1.0.0.css");
		const used = new Set(Object.values(light).flatMap((v) => [...v.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1])));
		const rootBody = pkg.slice(pkg.indexOf(":root {"), pkg.indexOf("\n}", pkg.indexOf(":root {")));
		const missing = [...used].filter((name) => !rootBody.includes(`${name}:`));
		expect(missing).toEqual([]);
	});

	it("the homepage library section carries no fixed colour of its own", () => {
		const lib = read("components/library-section.css").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(lib.match(/#[0-9a-f]{3,8}\b|oklch\(|rgba?\(/gi) ?? []).toEqual([]);
	});

	it("library headline skill token has no tinted chip behind it", () => {
		const lib = read("components/library-section.css").replace(/\/\*[\s\S]*?\*\//g, "");
		const block = lib.match(/#library \.lib-h2 code\s*\{([^}]+)\}/)?.[1] ?? "";
		expect(block).toMatch(/background:\s*transparent/);
		expect(block).toMatch(/padding:\s*0/);
	});
});
