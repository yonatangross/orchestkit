#!/usr/bin/env node
/**
 * check-site-links.mjs: crawl a built or deployed copy of the site, GET every
 * same-site link, and fail on 404 or 5xx.
 *
 * Why: CI checked README links only (.github/workflows/readme-link-audit.yml).
 * Nothing crawled orchestkit.dev, so a dead internal link shipped silently.
 *
 * POST-only endpoints (GET is 405 by design) live in
 * scripts/site-link-post-endpoints.json. They are never GET-checked; each is
 * POSTed its listed body and must answer 200. The listed bodies are JSON-RPC
 * ping: no tool call, no LLM call.
 *
 * Usage:
 *   node scripts/check-site-links.mjs [--base https://orchestkit.dev] [--max-pages 600]
 * Exit 0 clean, 1 broken links, 2 usage or crawl error (including a start page
 * that redirects to another origin).
 *
 * Network: CI only (scheduled workflow). Never run from pre-push.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ALLOWLIST = path.join(HERE, "site-link-post-endpoints.json");
const UA = "orchestkit-site-link-check/1.0 (+https://github.com/yonatangross/orchestkit)";

export function loadPostEndpoints(file = DEFAULT_ALLOWLIST) {
	return JSON.parse(readFileSync(file, "utf8")).endpoints;
}

// Script text is code, not markup: a template such as href="${url}" in it is no link (#5986).
// The first alternative steps over a whole script element, so no href inside it matches.
const HREF_RE = /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>|\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** Same-origin absolute URLs (hash dropped) for every href in the HTML. */
export function extractLinks(html, pageUrl, origin) {
	const out = new Set();
	for (const m of html.matchAll(HREF_RE)) {
		const raw = (m[1] ?? m[2] ?? "").replace(/&amp;/g, "&").trim();
		if (!raw || raw.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(raw)) continue;
		let u;
		try {
			u = new URL(raw, pageUrl);
		} catch {
			continue;
		}
		if (u.origin !== origin) continue;
		u.hash = "";
		out.add(u.href);
	}
	return [...out];
}

async function request(url, init, retries = 2) {
	for (let attempt = 0; ; attempt++) {
		try {
			const res = await fetch(url, { redirect: "follow", ...init, headers: { "user-agent": UA, ...(init?.headers ?? {}) } });
			if (res.status >= 500 && attempt < retries) {
				await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
				continue;
			}
			return res;
		} catch (err) {
			if (attempt >= retries) return { status: 0, error: String(err), headers: new Headers(), text: async () => "" };
			await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
		}
	}
}

const isBroken = (status) => status === 0 || status === 404 || status >= 500;

/**
 * Crawl from base. Returns { pages, checked, broken: [{url, status, from}], post: [{path, status, ok}] }.
 */
export async function crawl({ base, maxPages = 600, concurrency = 6, postEndpoints = loadPostEndpoints() }) {
	const origin = new URL(base).origin;
	const postPaths = new Set(postEndpoints.map((e) => e.path));
	const status = new Map(); // url -> status
	const from = new Map(); // url -> first page that linked it
	const queue = [new URL("/", base).href];
	from.set(queue[0], "(start)");
	const broken = [];
	let pages = 0;

	const crawlable = (u) => {
		const p = new URL(u).pathname;
		return !p.startsWith("/_next/") && !p.startsWith("/api/") && !/\.(png|jpe?g|svg|webp|gif|ico|css|js|mjs|json|xml|txt|pdf|zip|mp4|webm|woff2?)$/i.test(p);
	};

	async function visit(url) {
		const res = await request(url, { method: "GET" });
		// A start page that lands on another origin would have every link there
		// dropped by the same-origin filter: a false clean. Refuse instead.
		if (from.get(url) === "(start)" && res.url && new URL(res.url).origin !== origin) {
			const target = new URL(res.url).origin;
			throw new Error(`site-link-check: start page ${url} redirects to another origin (${target}); pass --base ${target}`);
		}
		status.set(url, res.status);
		if (isBroken(res.status)) {
			broken.push({ url, status: res.status, from: from.get(url) });
			return;
		}
		const type = res.headers.get("content-type") ?? "";
		if (!type.includes("text/html") || !crawlable(url) || pages >= maxPages) return;
		pages++;
		const html = await res.text();
		for (const link of extractLinks(html, res.url || url, origin)) {
			if (postPaths.has(new URL(link).pathname)) continue;
			if (status.has(link) || from.has(link)) continue;
			from.set(link, url);
			queue.push(link);
		}
	}

	const inflight = new Set();
	while (queue.length || inflight.size) {
		while (queue.length && inflight.size < concurrency) {
			const url = queue.shift();
			status.set(url, -1);
			const p = visit(url).finally(() => inflight.delete(p));
			inflight.add(p);
		}
		if (inflight.size) await Promise.race(inflight);
	}

	const post = [];
	for (const e of postEndpoints) {
		const res = await request(new URL(e.path, base).href, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify(e.body),
		});
		post.push({ path: e.path, status: res.status, ok: res.status === 200 });
	}

	return { pages, checked: status.size, broken, post };
}

async function main(argv) {
	const arg = (name, dflt) => {
		const i = argv.indexOf(name);
		return i >= 0 ? argv[i + 1] : dflt;
	};
	const base = arg("--base", process.env.SITE_BASE_URL || "https://orchestkit.dev");
	const maxPages = Number(arg("--max-pages", "600"));
	if (!/^https?:\/\//.test(base) || !Number.isFinite(maxPages)) {
		console.error("usage: check-site-links.mjs [--base <http(s) url>] [--max-pages N]");
		return 2;
	}
	const r = await crawl({ base, maxPages });
	for (const b of r.broken) console.log(`BROKEN ${b.status} ${b.url}  (linked from ${b.from})`);
	for (const p of r.post) console.log(`${p.ok ? "POST-OK" : "POST-FAIL"} ${p.status} ${p.path}`);
	const postFails = r.post.filter((p) => !p.ok).length;
	const verdict = r.broken.length || postFails ? "FAIL" : "PASS";
	console.log(
		`site-link-check ${verdict}: ${r.pages} pages crawled, ${r.checked} URLs checked, ${r.broken.length} broken, ${postFails} POST endpoint failures (base ${base})`,
	);
	if (r.pages === 0) {
		console.error("site-link-check: crawled 0 pages; the start page is not HTML or not reachable");
		return 2;
	}
	return verdict === "PASS" ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(err) => {
			console.error(err);
			process.exit(2);
		},
	);
}
