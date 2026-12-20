#!/usr/bin/env node
/**
 * Dead same-site links in the docs content (#5632).
 *
 * The weekly site-link-audit crawl found 115 same-site 404s. Almost all were
 * relative links copied from skill source files (`references/foo.md`) into
 * generated pages that live at a different URL, so the browser resolved them
 * against /docs/reference/skills/ and missed.
 *
 * This test needs no network: it walks every .mdx under docs/site/content/docs,
 * resolves each link the way a browser would from the page's URL, and fails
 * when a /docs/... target has no page. Generated pages are covered because the
 * generated MDX is committed. Also check the source Markdown shipped with
 * skills. The generator drops unresolved links, hiding them from a site crawl.
 *
 * ORK_SITE_CONTENT_DIR points the test at another content tree (used by the
 * self-check below and to show the arms red on an old tree).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOCS = process.env.ORK_SITE_CONTENT_DIR || path.join(ROOT, "docs/site/content/docs");

function walk(dir, suffix = ".mdx", out = []) {
	for (const name of readdirSync(dir)) {
		const p = path.join(dir, name);
		if (statSync(p).isDirectory()) walk(p, suffix, out);
		else if (name.endsWith(suffix)) out.push(p);
	}
	return out;
}

/** URL path ("/docs/a/b") served by a content file, or null. */
export function pageUrl(docsRoot, file) {
	let rel = path.relative(docsRoot, file).split(path.sep).join("/").replace(/\.mdx$/, "");
	if (rel === "index") rel = "";
	else if (rel.endsWith("/index")) rel = rel.slice(0, -"/index".length);
	return rel ? `/docs/${rel}` : "/docs";
}

// CI Meta runs with Node and no docs/site install. Keep the supported subset
// explicit. A closer must use the opener's marker and be at least as long.
function prose(text) {
	let fence = "";
	const spans = new Map();
	return text.split(/\r?\n/).map((line) => {
		const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
			return "";
		}
		// A backtick info string cannot itself contain a backtick.
		if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
			fence = marker[1];
			return "";
		}
		// Hide link syntax in code, but give matching spans the same placeholder
		// so a reference like [`foo`] can still find its definition.
		return line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, (span) => {
			const key = label(span);
			if (!spans.has(key)) spans.set(key, spans.size);
			return `\0${spans.get(key)}\0`;
		});
	}).join("\n");
}

// Inline links and definitions share destinations and optional titles.
const destination = /(?:<([^<>\n]+)>|((?:[^\s()<>]|\([^()\s]*\))+))/.source;
const title = /(?:(?:[ \t]+|[ \t]*\n[ \t]*)(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\((?:\\.|[^()\\\n])*\)))?/.source;
const inline = new RegExp(/\]\(\s*/.source + destination + title + /\s*\)/.source, "g");
// Allow one line break, never a blank line. Leave footnotes and inline links in prose.
const prefix = /^ {0,3}\[(?!\^)([^\]\n]+)\]:[ \t]*(?:\n[ \t]*)?(?!\[)/.source;
const definition = new RegExp(prefix + destination + title + /[ \t]*$/.source, "gm");
const label = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function extractTargets(text) {
	const out = [];
	const refs = new Map();
	const body = prose(text).replace(definition, (_, id, angled, bare) => {
		const key = label(id);
		if (!refs.has(key)) refs.set(key, angled ?? bare);
		return "";
	});
	// Mask destinations and titles before scanning for references. Keep the
	// inline suffix so the link text cannot become a shortcut reference.
	const remaining = body.replace(inline, (_, angled, bare) => {
		out.push(angled ?? bare);
		return "]()";
	});
	for (const m of remaining.matchAll(/\shref\s*=\s*"([^"]+)"/g)) out.push(m[1]);
	// Full, collapsed and shortcut references. A definition alone is not a link.
	if (refs.size) {
		for (const m of remaining.matchAll(/\[([^\[\]\n]+)\](?:\[([^\]\n]*)\]|(?!\())/g)) {
			const target = refs.get(label(m[2] || m[1]));
			if (target) out.push(target);
		}
	}
	return out;
}

const malformed = Symbol("malformed URL encoding");
function decodePath(value) {
	try {
		return decodeURIComponent(value);
	} catch (error) {
		if (error instanceof URIError) return malformed;
		throw error;
	}
}

/** Return a browser path, the malformed marker for bad escapes, or null to skip. */
export function resolveTarget(from, target) {
	if (!target || target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return null;
	if (target.includes("{") || target.includes("$")) return null;
	let u;
	try {
		u = new URL(target, `https://x.test${from}`);
	} catch {
		return null;
	}
	return decodePath(u.pathname);
}

// Plugin readers have no site root. Resolve file links from the document,
// and require a full URL for pages on the site.
function missingSkillLinks(file, text) {
	return extractTargets(text).filter((target) => {
		if (/^(?:#|\/\/|[a-z][a-z0-9+.-]*:)/i.test(target)) return false;
		const local = decodePath(target.split(/[?#]/)[0]);
		return local === malformed || local.startsWith("/") || !existsSync(path.resolve(path.dirname(file), local));
	});
}

/**
 * URL paths of the static pages the Next app serves under /docs
 * (app/docs/<route>/page.tsx, such as /docs/commands). They have no .mdx, so a
 * link to one would read as dead. Dynamic segments ([slug], [[...slug]]) are
 * skipped: their pages are the content files themselves.
 */
export function appRouteUrls(appDocsDir) {
	if (!existsSync(appDocsDir)) return [];
	return walk(appDocsDir, "page.tsx")
		.filter((f) => path.basename(f) === "page.tsx")
		.map((f) => path.relative(appDocsDir, path.dirname(f)).split(path.sep).join("/"))
		.filter((rel) => !/[[\]]/.test(rel))
		.map((rel) => (rel ? `/docs/${rel}` : "/docs"));
}

const APP_DOCS = path.join(ROOT, "docs/site/app/docs");

export function findDead(docsRoot, files = walk(docsRoot), read = readFileSync, appUrls = appRouteUrls(APP_DOCS)) {
	const urls = new Set([...files.map((f) => pageUrl(docsRoot, f)), ...appUrls]);
	const dead = [];
	for (const f of files) {
		const from = pageUrl(docsRoot, f);
		for (const t of extractTargets(read(f, "utf8"))) {
			const p = resolveTarget(from, t);
			if (p === malformed) {
				dead.push({ page: path.relative(docsRoot, f), target: t, resolved: "malformed URL encoding" });
				continue;
			}
			if (!p || !(p === "/docs" || p.startsWith("/docs/"))) continue;
			const clean = p.length > 1 ? p.replace(/\/$/, "") : p;
			if (!urls.has(clean)) dead.push({ page: path.relative(docsRoot, f), target: t, resolved: clean });
		}
	}
	return dead;
}

let passed = 0;
let failed = 0;
const check = (ok, name) => {
	console.log(`  ${ok ? "PASS" : "FAIL"}: ${name}`);
	if (ok) passed++;
	else failed++;
};

// Self-check: the resolver must flag the exact shape the audit found.
{
	const urls = new Set(["/docs/reference/skills/foo", "/docs/reference/skills/foo/bar"]);
	const res = (from, t) => {
		const p = resolveTarget(from, t);
		return p && urls.has(p);
	};
	check(!res("/docs/reference/skills/foo", "references/x.md"), "arm: relative file link from a flat skill page is dead");
	check(!!res("/docs/reference/skills/foo", "/docs/reference/skills/foo/bar"), "arm: absolute page link resolves");
	check(!!res("/docs/reference/skills/foo", "foo/bar#h"), "arm: relative page link with hash resolves");
	check(resolveTarget("/docs/a", "https://example.com/x") === null, "arm: external link skipped");
	const here = fileURLToPath(import.meta.url);
	const sample = "[ok](./test-site-content-links.mjs#x) [missing](../missing.md) [site](/docs/a) [web](https://example.com)";
	check(missingSkillLinks(here, sample).join() === "../missing.md,/docs/a", "arm: skill links resolve beside the source file");
	check(extractTargets("```\n[a](b.md)\n```\n`[c](d.md)` [e](f.md)").join() === "f.md", "arm: code fences and inline code skipped");
	for (const [form, markdown, target] of [
		["reference", "[a][ID]\n\n[id]: nope.md\n[unused]: ignored.md", "nope.md"],
		["blank line after a label", "[Note]:\n\n[l](missing.md)", "missing.md"],
		["separate paragraph", "[Note]\n\n[Note]:\n\nfile.md", ""],
		["inline link after a colon", "text\n[Note]: [l](missing.md)", "missing.md"],
		["blank line before quoted prose", "[a]: ok.md\n\n\"[l](missing.md)\"", "missing.md"],
		["footnote", "x[^1]\n\n[^1]: [l](missing.md)", "missing.md"],
		["footnote text", "x[^1]\n\n[^1]: note.md", ""],
		["reference on following lines", "[a]\r\n\r\n[a]:\r\n  file.md\r\n  \"[l](ignored.md)\"", "file.md"],
		["duplicate definition", "[a]\n\n[a]: first.md\n[a]: ignored.md", "first.md"],
		["code label", "[`foo`] [foo] [`bar`]\n\n[`foo`]: a.md\n[`bar`]: b.md", "a.md,b.md"],
		["longer backticks inside code", "`a `` [x](ignored.md) b` [a](nope.md)", "nope.md"],
		["text after a fence marker", "~~~\n~~~ more\n[x](ignored.md)\n~~~\n[a](nope.md)", "nope.md"],
		["HTML href", '<a href="nope.md">link</a>', "nope.md"],
		["collapsed and shortcut references", "[a][] [b]\n\n[a]: a.md\n[b]: b.md", "a.md,b.md"],
		["single-quoted title", "[a](nope.md 'title')", "nope.md"],
		["escaped title quote", "[a](nope.md 'what\\'s this?')", "nope.md"],
		["reference inside a title", "[a](nope.md \"see [unused]\")\n\n[unused]: ignored.md", "nope.md"],
		["parenthesised title", "[a](nope.md (title))", "nope.md"],
		["angle brackets", "[a](<no pe.md> \"title\")", "no pe.md"],
		["next line", "[a](\n  nope.md\n)", "nope.md"],
		["balanced parentheses", "[a](nope(1).md)", "nope(1).md"],
		["mixed fences", "```md\n~~~\n[x](ignored.md)\n```\n[a](nope.md)", "nope.md"],
		["shorter fence", "~~~~\n~~~\n[x](ignored.md)\n~~~~\n[a](nope.md)", "nope.md"],
		["inline backticks", "```[x](ignored.md)```\n[a](nope.md)", "nope.md"],
	]) {
		check(missingSkillLinks(here, markdown).join() === target, `arm: skill link with ${form}`);
	}
	check(missingSkillLinks(here, "[a](100%.md) [b](other.md)").join() === "100%.md,other.md", "arm: malformed escapes report dead links and scanning continues");
	const [bad, next] = findDead(DOCS, [path.join(DOCS, "sample.mdx")], () => "[a](/docs/100%.md) [b](/docs/missing)");
	check(bad?.page === "sample.mdx" && bad.target === "/docs/100%.md" && bad.resolved === "malformed URL encoding"
		&& next?.target === "/docs/missing", "arm: malformed site link names the page and scanning continues");
	const appPage = () => "[c](/docs/commands) [d](/docs/not-a-route)";
	const appDead = findDead(DOCS, [path.join(DOCS, "sample.mdx")], appPage, ["/docs/commands"]);
	check(appDead.length === 1 && appDead[0].target === "/docs/not-a-route", "arm: a static app route counts as a page, an unknown path stays dead");
	check(findDead(DOCS, [path.join(DOCS, "sample.mdx")], appPage, []).length === 2, "arm: without the app route the same link is dead");
	const routes = appRouteUrls(APP_DOCS);
	check(routes.includes("/docs/commands") && !routes.some((r) => r.includes("[")), "arm: app routes list /docs/commands and skip dynamic segments");
	const fake = mkdtempSync(path.join(tmpdir(), "ork-app-routes-"));
	try {
		mkdirSync(path.join(fake, "ghost"));
		writeFileSync(path.join(fake, "ghost", "homepage.tsx"), "");
		mkdirSync(path.join(fake, "real"));
		writeFileSync(path.join(fake, "real", "page.tsx"), "");
		const found = appRouteUrls(fake);
		check(found.join() === "/docs/real", "arm: only a file named exactly page.tsx makes a route (homepage.tsx does not)");
	} finally {
		rmSync(fake, { recursive: true, force: true });
	}
}

const dead = findDead(DOCS);
for (const d of dead.slice(0, 40)) console.log(`    dead: ${d.page} -> ${d.target} (${d.resolved})`);
if (dead.length > 40) console.log(`    ... and ${dead.length - 40} more`);
check(dead.length === 0, `no dead same-site /docs links in generated and authored content (${dead.length} found)`);

const skills = path.join(ROOT, "src/skills");
const templates = path.join(skills, "assess/references/decision-templates");
let broken = 0;
for (const file of walk(skills, ".md")) {
	// Decision templates link to the output files created at render time.
	if (path.dirname(file) === templates && file.endsWith(".template.md")) continue;
	for (const target of missingSkillLinks(file, readFileSync(file, "utf8"))) {
		console.log(`    dead: ${path.relative(ROOT, file)} -> ${target}`);
		broken++;
	}
}
check(broken === 0, `skill Markdown links work outside the docs site (${broken} found)`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
