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
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

/** Link targets in an MDX body, skipping code fences and inline code. */
export function extractTargets(text) {
	const out = [];
	let inFence = false;
	for (const line of text.split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const bare = line.replace(/`[^`]*`/g, "");
		for (const m of bare.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push(m[1]);
		for (const m of bare.matchAll(/\shref\s*=\s*"([^"]+)"/g)) out.push(m[1]);
	}
	return out;
}

/** Resolve a link from a page URL like a browser. Returns a path, or null to skip. */
export function resolveTarget(from, target) {
	if (!target || target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return null;
	if (target.includes("{") || target.includes("$")) return null;
	let u;
	try {
		u = new URL(target, `https://x.test${from}`);
	} catch {
		return null;
	}
	return decodeURIComponent(u.pathname);
}

// Plugin readers have no site root. Resolve file links from the document,
// and require a full URL for pages on the site.
function missingSkillLinks(file, text) {
	return extractTargets(text).filter((target) => {
		if (/^(?:#|\/\/|[a-z][a-z0-9+.-]*:)/i.test(target)) return false;
		const local = decodeURIComponent(target.split(/[?#]/)[0]);
		return local.startsWith("/") || !existsSync(path.resolve(path.dirname(file), local));
	});
}

export function findDead(docsRoot) {
	const files = walk(docsRoot);
	const urls = new Set(files.map((f) => pageUrl(docsRoot, f)));
	const dead = [];
	for (const f of files) {
		const from = pageUrl(docsRoot, f);
		for (const t of extractTargets(readFileSync(f, "utf8"))) {
			const p = resolveTarget(from, t);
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
