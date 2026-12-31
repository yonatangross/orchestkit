// @vitest-environment node
/**
 * scripts/check-site-links.mjs against a local fixture site: a clean site
 * passes, a planted dead link fails, a 5xx fails, and the POST-only MCP paths
 * are POSTed (never GET) and must answer 200. localhost only, no network.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { crawl, extractLinks, loadPostEndpoints } from "../scripts/check-site-links.mjs";

type Routes = Record<string, { status: number; html?: string; location?: string }>;

let server: Server | undefined;
const seen: string[] = [];

async function serve(routes: Routes): Promise<string> {
	seen.length = 0;
	server = createServer((req, res) => {
		const p = new URL(req.url ?? "/", "http://x").pathname;
		seen.push(`${req.method} ${p}`);
		if (p === "/api/mcp" || p === "/api/mcp/actions") {
			if (req.method !== "POST") {
				res.writeHead(405, { allow: "POST" }).end();
				return;
			}
			res.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":1,"result":{}}');
			return;
		}
		const r = routes[p];
		if (!r) {
			res.writeHead(404, { "content-type": "text/html" }).end("<p>not found</p>");
			return;
		}
		const redirect = r.location ? { location: r.location } : {};
		res.writeHead(r.status, { "content-type": "text/html", ...redirect }).end(r.html ?? "");
	});
	await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
	return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

afterEach(async () => {
	await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
	server = undefined;
});

const page = (...hrefs: string[]) =>
	`<html><body>${hrefs.map((h) => `<a href="${h}">x</a>`).join("")}<a href="/api/mcp">mcp</a><a href="mailto:a@b.c">m</a><a href="https://example.com/">ext</a></body></html>`;

const CLEAN: Routes = {
	"/": { status: 200, html: page("/docs", "/docs#top", "/skills/x") },
	"/docs": { status: 200, html: page("/", "/skills/x") },
	"/skills/x": { status: 200, html: page("/docs") },
};

describe("check-site-links", () => {
	it("the allowlist names both POST-only MCP endpoints", () => {
		const paths = loadPostEndpoints().map((e: { path: string }) => e.path);
		expect(paths).toEqual(["/api/mcp", "/api/mcp/actions"]);
	});

	it("extractLinks keeps same-origin links, drops hashes, mailto and other origins", () => {
		const links = extractLinks(page("/a#h", "b"), "http://s.test/dir/", "http://s.test");
		expect(links.sort()).toEqual(["http://s.test/a", "http://s.test/api/mcp", "http://s.test/dir/b"]);
	});

	it("extractLinks skips href templates inside script text and keeps the links around it (#5986)", () => {
		const html = '<a href="/before">x</a><script type="module">el.innerHTML=`<a href="${url}">y</a>`;</script ><a href="/after">z</a>';
		const links = extractLinks(html, "http://s.test/lab/p.html", "http://s.test");
		expect(links.sort()).toEqual(["http://s.test/after", "http://s.test/before"]);
	});

	it("PASS on a clean site, and POSTs (never GETs) the MCP endpoints", async () => {
		const base = await serve(CLEAN);
		const r = await crawl({ base });
		expect(r.broken).toEqual([]);
		expect(r.pages).toBe(3);
		expect(r.post.every((p: { ok: boolean }) => p.ok)).toBe(true);
		expect(seen).not.toContain("GET /api/mcp");
		expect(seen).toContain("POST /api/mcp");
		expect(seen).toContain("POST /api/mcp/actions");
	});

	it("FAIL on a planted dead link, naming the page that links it", async () => {
		const base = await serve({ ...CLEAN, "/docs": { status: 200, html: page("/", "/gone") } });
		const r = await crawl({ base });
		expect(r.broken).toEqual([{ url: `${base}/gone`, status: 404, from: `${base}/docs` }]);
	});

	it("FAIL on a 5xx", async () => {
		const base = await serve({ ...CLEAN, "/skills/x": { status: 503 } });
		const r = await crawl({ base });
		expect(r.broken.map((b: { status: number }) => b.status)).toEqual([503]);
	});

	it("FAIL when the start page redirects to another origin, never a false clean", async () => {
		const target = await serve(CLEAN);
		const legacy = createServer((_req, res) => {
			res.writeHead(301, { location: `${target}/` }).end();
		});
		await new Promise<void>((ok) => legacy.listen(0, "127.0.0.1", ok));
		const base = `http://127.0.0.1:${(legacy.address() as AddressInfo).port}`;
		try {
			await expect(crawl({ base })).rejects.toThrow(`redirects to another origin (${target})`);
		} finally {
			await new Promise<void>((ok) => legacy.close(() => ok()));
		}
	});

	it("follows a same-origin start redirect", async () => {
		const base = await serve({ ...CLEAN, "/": { status: 307, location: "/docs" } });
		const r = await crawl({ base });
		expect(r.broken).toEqual([]);
		expect(r.pages).toBeGreaterThan(0);
	});
});
