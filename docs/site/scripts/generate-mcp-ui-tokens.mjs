#!/usr/bin/env node
// Writes the two modules an MCP App view is built from:
//   lib/generated/mcp-ui-tokens.ts    from app/global.css, so the views read the
//                                     same colors, radii and shadows as the site
//   lib/generated/mcp-app-sources.ts  from lib/mcp-app (element, components, CSS)
// A view ships as one string with nothing to link, so both travel inside it.
//
//   node scripts/generate-mcp-ui-tokens.mjs           write the modules
//   node scripts/generate-mcp-ui-tokens.mjs --check   fail if one is stale

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Top-level blocks only: a header starts a line and sits inside no other block.
const LIGHT_BLOCKS = [/^@theme \{/gm, /^@theme static \{/gm, /^:root \{/gm];
const DARK_BLOCKS = [/^\.dark \{/gm];
const KEEP = /^--(color-fd-|yy-|radius-|shadow-|duration-|ease-|gradient-trace)/;
// The design-token package global.css imports; its values resolve the site's var() mappings.
export const TOKENS_FILE = "app/tokens/design-tokens-1.0.0.css";

/** How many blocks are open at `end`. */
function depthAt(css, end) {
	let depth = 0;
	for (let i = 0; i < end; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}") depth--;
	}
	return depth;
}

/**
 * A block's own declarations. A nested rule (a media or supports condition, a
 * selector) applies only some of the time, so it is dropped with its prelude.
 */
function ownDeclarations(body) {
	let own = "";
	let pending = "";
	let depth = 0;
	for (const char of body) {
		if (char === "{") {
			if (depth++ === 0) pending = "";
		} else if (char === "}") {
			depth--;
		} else if (depth === 0) {
			pending += char;
			if (char === ";") {
				own += pending;
				pending = "";
			}
		}
	}
	// The last declaration of a block may leave its semicolon out.
	return `${own}${pending};`;
}

/** The body of every top-level block that `header` matches, braces balanced. */
function bodies(css, header) {
	const found = [];
	for (const match of css.matchAll(header)) {
		if (depthAt(css, match.index) !== 0) continue;
		const open = css.indexOf("{", match.index);
		let depth = 0;
		for (let i = open; i < css.length; i++) {
			if (css[i] === "{") depth++;
			else if (css[i] === "}" && --depth === 0) {
				found.push(css.slice(open + 1, i));
				break;
			}
		}
	}
	return found;
}

function tokensIn(css, headers) {
	const tokens = {};
	for (const header of headers) {
		const blocks = bodies(css, header);
		if (blocks.length === 0) {
			throw new Error(`global.css has no block matching ${header.source}`);
		}
		for (const body of blocks) {
			for (const [, name, value] of ownDeclarations(body).matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
				if (KEEP.test(name)) tokens[name] = value.trim().replace(/\s+/g, " ");
			}
		}
	}
	return Object.fromEntries(Object.entries(tokens).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Every custom property of the token package, per scheme (dark is light plus `.dark`). */
export function packageRefs(tokensSource) {
	const css = tokensSource.replace(/\/\*[\s\S]*?\*\//g, "");
	const all = (headers) => {
		const out = {};
		for (const header of headers) {
			for (const body of bodies(css, header)) {
				for (const [, name, value] of ownDeclarations(body).matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
					out[name] = value.trim().replace(/\s+/g, " ");
				}
			}
		}
		return out;
	};
	const light = all([/^:root \{/gm]);
	return { light, dark: { ...light, ...all([/^\.dark \{/gm]) } };
}

const round = (n, digits) => Number(n.toFixed(digits)).toString();

/** `#rrggbb` as `oklch(L C H)`: the views and the contrast tests read one notation. */
function hexToOklch(hex) {
	const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
	const [r, g, b] = [1, 3, 5].map((i) => lin(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	const C = Math.hypot(A, B);
	const H = C < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
	return `oklch(${round(L, 4)} ${round(C, 4)} ${round(H, 2)})`;
}

/**
 * A site value with the package's var() references replaced by their values
 * for one scheme, then written as plain oklch where it is a single colour:
 * hex becomes oklch, `oklch(... / 8%)` becomes `/ 0.08`, and
 * `color-mix(in oklch, <colour> N%, transparent)` becomes that colour at alpha
 * N/100. A view is one document with no stylesheet to link, so it cannot
 * resolve a package var() itself. References to site tokens stay as they are.
 */
export function resolveValue(value, refs) {
	let out = value;
	for (let i = 0; i < 12; i++) {
		const next = out.replace(/var\(\s*(--[\w-]+)\s*\)/g, (whole, name) => (name in refs ? refs[name] : whole));
		if (next === out) break;
		out = next;
	}
	out = out.replace(/#[0-9a-fA-F]{6}\b/g, (hex) => hexToOklch(hex));
	out = out.replace(/(oklch\([^()]*\/\s*)([\d.]+)%\s*\)/g, (_, head, pct) => `${head}${round(Number(pct) / 100, 4)})`);
	out = out.replace(
		/^color-mix\(in oklch, oklch\(([\d.]+) ([\d.]+) ([\d.]+)\) ([\d.]+)%, transparent\)$/,
		(_, L, C, H, pct) => `oklch(${L} ${C} ${H} / ${round(Number(pct) / 100, 4)})`,
	);
	return out;
}

/**
 * `light` is the default scheme, `dark` holds only what differs in dark: what
 * `.dark` overrides, plus any light token whose package reference has another
 * value in dark. Without `tokensSource` values are read as written.
 */
export function parseTokens(source, tokensSource) {
	const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
	const light = tokensIn(css, LIGHT_BLOCKS);
	const darkOwn = tokensIn(css, DARK_BLOCKS);
	if (!tokensSource) return { light, dark: darkOwn };
	const refs = packageRefs(tokensSource);
	const resolve = (tokens, scheme) =>
		Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, resolveValue(v, refs[scheme])]));
	const lightOut = resolve(light, "light");
	const darkOut = resolve(darkOwn, "dark");
	for (const [name, value] of Object.entries(light)) {
		if (name in darkOut) continue;
		const inDark = resolveValue(value, refs.dark);
		if (inDark !== lightOut[name]) darkOut[name] = inDark;
	}
	const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
	return { light: sorted(lightOut), dark: sorted(darkOut) };
}

export function renderTokensModule(source, tokensSource) {
	const { light, dark } = parseTokens(source, tokensSource);
	const block = (name, tokens) =>
		`export const ${name}: Readonly<Record<string, string>> = ${JSON.stringify(tokens, null, "\t")};\n`;
	return [
		"// GENERATED from app/global.css by scripts/generate-mcp-ui-tokens.mjs.",
		"// Do not edit. Run `npm run gen:mcp-ui-tokens` after a token changes.",
		"",
		block("MCP_UI_LIGHT_TOKENS", light),
		block("MCP_UI_DARK_TOKENS", dark),
	].join("\n");
}

/** The files of lib/mcp-app as strings: a view is served as one document. */
export function renderSourcesModule(site) {
	const read = (rel) => {
		const source = readFileSync(resolve(site, "lib/mcp-app", rel), "utf8");
		if (/<\/script/i.test(source)) throw new Error(`lib/mcp-app/${rel} would close its script element`);
		return source;
	};
	const tags = readdirSync(resolve(site, "lib/mcp-app/components"))
		.filter((file) => file.endsWith(".js"))
		.map((file) => file.slice(0, -3))
		.sort();
	const css = read("views.css").replace(/\/\*[\s\S]*?\*\//g, "").trim();
	return [
		"// GENERATED from lib/mcp-app by scripts/generate-mcp-ui-tokens.mjs.",
		"// Do not edit. Run `npm run gen:mcp-ui-tokens` after a view source changes.",
		"",
		`export type McpViewTag = ${tags.map((tag) => JSON.stringify(tag)).join(" | ")};`,
		"",
		"export const MCP_APP_SOURCES: Readonly<{",
		"\tbase: string;",
		"\tcss: string;",
		"\tcomponents: Readonly<Record<McpViewTag, string>>;",
		"}> = {",
		`\tbase: ${JSON.stringify(read("base.js"))},`,
		`\tcss: ${JSON.stringify(css)},`,
		"\tcomponents: {",
		...tags.map((tag) => `\t\t${JSON.stringify(tag)}: ${JSON.stringify(read(`components/${tag}.js`))},`),
		"\t},",
		"};",
		"",
	].join("\n");
}

function main(args) {
	const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const modules = {
		"lib/generated/mcp-ui-tokens.ts": renderTokensModule(
			readFileSync(resolve(site, "app/global.css"), "utf8"),
			readFileSync(resolve(site, TOKENS_FILE), "utf8"),
		),
		"lib/generated/mcp-app-sources.ts": renderSourcesModule(site),
	};
	let stale = 0;
	for (const [rel, next] of Object.entries(modules)) {
		const out = resolve(site, rel);
		if (!args.includes("--check")) {
			writeFileSync(out, next);
			console.log(`[mcp-ui] wrote ${rel}`);
			continue;
		}
		let current = "";
		try {
			current = readFileSync(out, "utf8");
		} catch {
			// A missing module is stale like any other.
		}
		if (current === next) continue;
		console.error(`[mcp-ui] ${rel} is stale. Run \`npm run gen:mcp-ui-tokens\` and commit it.`);
		stale = 1;
	}
	return stale;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = main(process.argv.slice(2));
}
