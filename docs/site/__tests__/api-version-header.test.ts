// Guards the dated API-Version signal: middleware stamps it on every API
// response (every app/api route, every public alias next.config.mjs rewrites
// into /api, errors and the MCP endpoint), OpenAPI info.version is the same
// constant, and the versioning docs page exists. The route list and the alias
// list are read from the real tree and the real config, never typed here.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/analytics-server", () => ({
	reportServerEvent: vi.fn(),
	reportServerEvents: vi.fn(),
}));

import { SUNSET_NOTICE_MONTHS } from "@/lib/api-policy";
import { API_ALIAS_PATHS, API_VERSION, isApiPath, isSupportedApiVersion } from "@/lib/api-version";
import { buildOpenApiSpec } from "@/lib/openapi/spec";
import { deprecationHeaders } from "@/lib/problem";
import { middleware } from "@/middleware";
import nextConfig from "../next.config.mjs";

const SITE_ROOT = resolve(__dirname, "..");
const API_DIR = join(SITE_ROOT, "app", "api");

/** Every app/api route file, as a concrete request path. */
function apiRoutePaths(): string[] {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			const full = join(dir, name);
			if (statSync(full).isDirectory()) walk(full);
			else if (/^route\.(ts|tsx|js)$/.test(name)) {
				const rel = relative(API_DIR, dir).split(sep).filter(Boolean);
				// Dynamic segments ([slug], [...path]) get a concrete sample value.
				const concrete = rel.map((s) => (s.startsWith("[") ? "sample" : s));
				out.push(["/api", ...concrete].join("/"));
			}
		}
	};
	walk(API_DIR);
	return out.sort();
}

type Rewrite = { source: string; destination: string };
async function apiRewrites(): Promise<Rewrite[]> {
	const raw = await (nextConfig as { rewrites: () => Promise<unknown> }).rewrites();
	const list = Array.isArray(raw)
		? (raw as Rewrite[])
		: [
				...((raw as { beforeFiles?: Rewrite[] }).beforeFiles ?? []),
				...((raw as { afterFiles?: Rewrite[] }).afterFiles ?? []),
				...((raw as { fallback?: Rewrite[] }).fallback ?? []),
			];
	return list.filter((r) => r.destination.startsWith("/api"));
}

function get(path: string, accept = "application/json") {
	return new NextRequest(`https://orchestkit.dev${path}`, {
		headers: { accept, "user-agent": "node" },
	});
}

async function versionOf(req: NextRequest): Promise<string | null> {
	const res = await middleware(req);
	return res.headers.get("API-Version");
}

describe("API-Version constant", () => {
	it("is a dated version (YYYY-MM-DD)", () => {
		expect(API_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(Number.isNaN(Date.parse(`${API_VERSION}T00:00:00Z`))).toBe(false);
	});
});

describe("API-Version header on every API response", () => {
	const routes = apiRoutePaths();

	it("found the real route list", () => {
		expect(routes).toContain("/api/health");
		expect(routes).toContain("/api/mcp");
		expect(routes.length).toBeGreaterThan(15);
	});

	it.each(routes)("GET %s carries API-Version", async (path) => {
		expect(await versionOf(get(path))).toBe(API_VERSION);
	});

	it("every public alias next.config rewrites into /api is an API path", async () => {
		const rewrites = await apiRewrites();
		expect(rewrites.length).toBeGreaterThan(10);
		for (const r of rewrites) {
			if (r.source.startsWith("/api/")) continue;
			expect(API_ALIAS_PATHS.has(r.source), `${r.source} missing from API_ALIAS_PATHS`).toBe(true);
		}
	});

	it.each([...API_ALIAS_PATHS])("GET %s (alias) carries API-Version", async (path) => {
		expect(await versionOf(get(path))).toBe(API_VERSION);
	});

	it("an unknown /api path (404 from the app/api/[...path] catch-all) carries it", async () => {
		// Middleware passes it through to the catch-all, which answers the 404;
		// the header set here rides on that response.
		expect(await versionOf(get("/api/does-not-exist-zz"))).toBe(API_VERSION);
	});

	it("a rejected bearer answers 401 that still carries it", async () => {
		const req = new NextRequest("https://orchestkit.dev/api/health", {
			headers: { accept: "application/json", authorization: "Bearer not-a-real-token" },
		});
		const res = await middleware(req);
		expect(res.status).toBe(401);
		expect(res.headers.get("API-Version")).toBe(API_VERSION);
	});

	it("an MCP streamable HTTP POST carries it", async () => {
		const req = new NextRequest("https://orchestkit.dev/api/mcp", {
			method: "POST",
			headers: {
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(await versionOf(req)).toBe(API_VERSION);
	});

	// The spec promises the header on every API response, so every path it
	// publishes is checked, including the ones that live outside /api.
	it.each(Object.keys(buildOpenApiSpec().paths))(
		"published OpenAPI path %s carries API-Version",
		async (path) => {
			const concrete = path.replace(/\{[^}]+\}/g, "sample");
			expect(await versionOf(get(concrete))).toBe(API_VERSION);
		},
	);

	it("an identity registration POST carries it", async () => {
		const req = new NextRequest("https://orchestkit.dev/agent/identity", {
			method: "POST",
			headers: { accept: "application/json", "content-type": "application/json" },
			body: JSON.stringify({ type: "anonymous" }),
		});
		expect(await versionOf(req)).toBe(API_VERSION);
	});

	it.each([
		["no bearer", {}],
		["a rejected bearer", { authorization: "Bearer not-a-real-token" }],
	])("an identity read with %s carries it", async (_label, extra) => {
		const req = new NextRequest("https://orchestkit.dev/agent/identity", {
			headers: { accept: "application/json", ...extra },
		});
		expect(await versionOf(req)).toBe(API_VERSION);
	});

	it("HTML pages do not carry it", async () => {
		expect(isApiPath("/docs")).toBe(false);
		expect(await versionOf(get("/docs", "text/html"))).toBeNull();
	});

	it("is exposed to cross-origin readers", () => {
		const config = readFileSync(join(SITE_ROOT, "next.config.mjs"), "utf8");
		expect(config).toMatch(/"Access-Control-Expose-Headers",[\s\S]{0,900}?"API-Version",/);
	});
});

describe("API-Version requests", () => {
	it.each([
		[API_VERSION, true],
		["2024-02-29", true],
		["2023-02-29", false],
		["2024-04-31", false],
		["2024-1-01", false],
		["2024-01-01T00:00:00Z", false],
		["2099-01-01", false],
		["", false],
	] as const)("checks calendar date %s", (value, accepted) => {
		expect(isSupportedApiVersion(value)).toBe(accepted);
	});

	it.each(["/api/search", "/api/v1/search", "/ask"])("serves the latest revision on %s", async (path) => {
		for (const version of [null, "2024-02-29", API_VERSION]) {
			const req = get(path);
			if (version) req.headers.set("API-Version", version);
			const res = await middleware(req);
			expect(res.headers.get("x-middleware-next")).toBe("1");
			expect(res.headers.get("API-Version")).toBe(API_VERSION);
		}
	});

	it.each([
		["/api/health", "2099-01-01"],
		["/api/v1/search", "2023-02-29"],
		["/ask", "unknown"],
	])("rejects invalid versions on %s", async (path, version) => {
		const req = get(path);
		req.headers.set("API-Version", version);
		const res = await middleware(req);
		expect(res.status).toBe(400);
		expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
		expect(res.headers.get("API-Version")).toBe(API_VERSION);
		expect(await res.json()).toMatchObject({
			type: "https://orchestkit.dev/api-policy",
			title: "Unsupported API version",
			status: 400,
			detail: expect.stringContaining(API_VERSION),
			supported_versions: [API_VERSION],
			instance: path,
		});
	});

	it.each([...API_ALIAS_PATHS, "/agent/identity"].filter((path) => path !== "/ask"))(
		"ignores invalid request versions and stamps the response on %s",
		async (path) => {
			const req = get(path);
			req.headers.set("API-Version", "unknown");
			const res = await middleware(req);
			expect(res.status).toBe((await middleware(get(path))).status);
			expect(res.headers.get("API-Version")).toBe(API_VERSION);
		},
	);

	it("ignores version requests on HTML pages", async () => {
		const req = get("/docs", "text/html");
		req.headers.set("API-Version", "unknown");
		expect((await middleware(req)).status).toBe(200);
	});
});

describe("published policy", () => {
	it("OpenAPI info.version equals the constant", () => {
		const spec = buildOpenApiSpec();
		expect(spec.info.version).toBe(API_VERSION);
		expect(spec["x-api-versioning"].current).toBe(API_VERSION);
		expect(spec["x-api-versioning"].header).toBe("API-Version");
	});

	it("the guide's header example is what deprecationHeaders emits", () => {
		const body = readFileSync(
			join(SITE_ROOT, "content", "docs", "guides", "api-versioning.mdx"),
			"utf8",
		);
		const emitted = deprecationHeaders({
			deprecation: new Date("2026-01-01T00:00:00Z"),
			sunset: new Date("2026-07-01T00:00:00Z"),
			migrationDocsUrl: "https://orchestkit.dev/api-policy",
		});
		for (const [name, value] of Object.entries(emitted)) {
			expect(body).toContain(`\n${name}: ${value}\n`);
		}
	});

	it("the versioning docs page exists and states the four rules", () => {
		const page = join(SITE_ROOT, "content", "docs", "guides", "api-versioning.mdx");
		expect(existsSync(page)).toBe(true);
		const body = readFileSync(page, "utf8");
		expect(body).toContain("API-Version");
		expect(body).toMatch(/breaking/i);
		// The page states the window in prose; this ties it to the constant.
		expect(body).toContain(`${SUNSET_NOTICE_MONTHS} months`);
		expect(body).toContain("RFC 9745");
		expect(body).toContain("RFC 8594");
		expect(body).toContain('rel="deprecation"');
	});
});
