import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { GET as navigation } from "@/app/llms.txt/route";
import { GET as developers } from "@/app/(home)/developers/llms.txt/route";
import { GET as apiIndex } from "@/app/api/llms.txt/route";
import { GET as catalog } from "@/app/api/well-known/api-catalog/route";
import { GET as ard } from "@/app/api/well-known/ard/route";
import { GET as aiCatalog } from "@/app/api/well-known/ai-catalog/route";
import { GET as openapi } from "@/app/api/openapi/route";
import { GET as auth } from "@/app/auth.md/route";
import { GET as directory } from "@/app/api/route";
import { GET as docsCard } from "@/app/api/well-known/mcp-server-card/route";
import { GET as actionsCard } from "@/app/api/well-known/mcp-actions-server-card/route";
import { isServedPath } from "@/lib/agent-404";
import { SITE } from "@/lib/constants";
import { hasMarkdownTwin } from "@/lib/page-markdown";
import { siteHeaders, siteRewrites } from "@/lib/site-http-rules.mjs";

// Feed the real navigation generator from source without compiling MDX.
vi.mock("@/lib/source", () => ({
	source: {
		getPages() {
			return readdirSync(join(__dirname, "../content/docs"), { recursive: true })
				.filter((file) => file.endsWith(".mdx"))
				.map((file) => {
					const slug = file.replaceAll("\\", "/").replace(/(?:^|\/)index\.mdx$|\.mdx$/, "");
					return { slugs: slug.split("/"), url: "/docs/" + slug };
				});
		},
	},
}));

const file = (name: string) => join(__dirname, "..", name);
const read = (name: string) => readFileSync(file(name), "utf8");
const rewrites = new Map(siteRewrites().map(({ source, destination }) => [source, destination]));

// Neither the generic /api catchall nor an allowlist entry proves a route exists.
function checkTarget(path: string) {
	expect(isServedPath(path), path).toBe(true);
	const versioned = rewrites.get("/api/v1/:path*");
	const target = rewrites.get(path) ?? (versioned && path.startsWith("/api/v1/")
		? versioned.replace(":path*", path.slice("/api/v1/".length)) : path);
	if (statSync(file("public" + target), { throwIfNoEntry: false })?.isFile()) return;
	for (const dir of ["app", "app/(home)"]) {
		if (existsSync(file(dir + target + "/page.tsx"))) return;
		const route = dir + target + "/route.ts";
		if (existsSync(file(route))) {
			expect(read(route), path).toMatch(/^export (?:async function |function |const )(?:GET|POST)\b/m);
			return;
		}
	}
	if (target.endsWith(".md") && hasMarkdownTwin(target.slice(1, -3))) {
		expect(read("middleware.ts")).toContain("if (hasMarkdownTwin(slug))");
		expect(read("app/api/page-md/[slug]/route.ts")).toContain("export async function GET");
		return;
	}
	if (target === "/docs" || target.startsWith("/docs/")) {
		expect(existsSync(file("app/docs/[[...slug]]/page.tsx"))).toBe(true);
		if (target === "/docs") return;
		expect([".mdx", "/index.mdx"].some((suffix) => existsSync(file("content" + target + suffix))), path).toBe(true);
		return;
	}
	throw new Error(`Missing discovery target: ${path} resolves to ${target}`);
}

it("backs local discovery links and advertised protocols with handlers", async () => {
	const paths = new Set<string>();
	function add(href: string) {
		const url = new URL(href, SITE.domain);
		if (url.origin === SITE.domain) paths.add(decodeURI(url.pathname).replace(/\/$/, "") || "/");
	}

	const links = siteHeaders().flatMap(({ headers }) => headers)
		.filter(({ key }) => key.toLowerCase() === "link").map(({ value }) => value).join(",");
	for (const [, href] of links.matchAll(/<([^>]+)>/g)) add(href);
	expect(paths.has("/.well-known/api-catalog")).toBe(true);

	const indexes = await Promise.all([navigation(), developers(), apiIndex()].map((r) => r.text()));
	for (const text of indexes) {
		for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) add(href);
		// Slash commands such as /ork:review-pr are not site paths.
		for (const [, href] of text.matchAll(/`(?:GET |POST )?(\/(?!ork:)[^\s`]+)`/g)) add(href);
		for (const [href] of text.matchAll(/https?:\/\/[^\s`<>)\]]+/g)) add(href.replace(/[.,;:]$/, ""));
	}
	const catalogs = [await ard().json(), await aiCatalog().json()];
	const documents = await Promise.all([catalog(), directory(), docsCard(), actionsCard()]
		.map((r) => r.text()));
	documents.push(...catalogs.map((item) => JSON.stringify(item)));
	for (const text of documents) {
		JSON.parse(text, (_key, value) => {
			if (typeof value === "string" && /^(?:https?:\/\/|\/)/.test(value)) add(value);
			return value;
		});
	}
	expect([...paths]).toEqual(expect.arrayContaining(["/api/health", "/developers.md", "/api/mcp/actions"]));
	for (const path of paths) checkTarget(path);

	// A working URL can still speak the wrong protocol. Review new resource
	// kinds explicitly and check both MCP dispatchers and the NLWeb handler.
	const spec = await openapi().json();
	const discovery = [links, await auth().text(), JSON.stringify(spec), ...indexes, ...documents].join("\n");
	expect(discovery).not.toMatch(/\bA2A\b|agent-card\.json|agent-to-agent/i);
	const contracts: Record<string, string> = {
		"mcp:docs": "/api/mcp/server-card",
		"mcp:actions": "/api/mcp/actions/server-card",
		"skills:index": "/.well-known/agent-skills/index.json",
		"api:openapi": "/openapi.json",
		"api-catalog:rfc9727": "/.well-known/api-catalog",
	};
	for (const { entries } of catalogs) {
		for (const { identifier, url } of entries) {
			const kind = identifier.split(":").slice(3).join(":");
			expect(new URL(url).pathname, identifier).toBe(contracts[kind]);
		}
	}
	for (const path of ["/api/mcp", "/api/mcp/actions"]) {
		const handler = read("app" + path + "/route.ts");
		expect(handler).toMatch(/^export (?:async function|const) POST\b/m);
		for (const method of ["initialize", "tools/list", "tools/call"]) {
			expect(handler, path).toContain(`case "${method}":`);
		}
	}
	expect(rewrites.get("/ask")).toBe("/api/ask");
	const ask = read("app/api/ask/route.ts");
	expect(ask).toContain("export async function POST");
	expect(ask).toContain("export async function GET");
	expect(ask).toContain("sseResponse(");
	const params = spec.paths["/ask"].get.parameters;
	expect(params).toContainEqual(expect.objectContaining({ name: "query", required: false }));
	expect(params).toContainEqual(expect.objectContaining({
		name: "mode", schema: expect.objectContaining({ enum: ["list", "summarize", "generate"] }),
	}));
	expect(spec.components.schemas.AskRequest.properties.mode.enum).toEqual(["list", "summarize", "generate"]);
});
