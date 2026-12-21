import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/doc-markdown", () => ({ getDocMarkdown: async () => null }));
vi.mock("@/lib/analytics-server", () => ({ reportServerEvents: vi.fn() }));

describe("MCP directory metadata", () => {
	// The pinned catalog also covers the two callable aliases hidden from discovery.
	it.each([
		["/api/mcp", 3],
		["/api/v1/mcp", 5],
		["/api/mcp/actions", 3],
	] as const)("%s lists readable titles and accurate hints", async (path, count) => {
		const { POST } = path === "/api/mcp/actions"
			? await import("@/app/api/mcp/actions/route")
			: path === "/api/v1/mcp"
				? await import("@/app/api/v1/mcp/route")
				: await import("@/app/api/mcp/route");
		const response = await POST(new Request(`https://orchestkit.dev${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		}));
		const { tools } = (await response.json()).result;
		expect(tools).toHaveLength(count);
		for (const { name, title, annotations } of tools) {
			expect(title, name).toMatch(/\S/);
			expect(title, name).not.toBe(name);
			expect(title, name).not.toContain("_");
			expect(annotations, name).toMatchObject({
				title,
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			});
		}
	});

	it.each([["logo.png", 512], ["logo-400.png", 400]] as const)(
		"%s is a square PNG of side %i",
		(file, size) => {
			const png = readFileSync(`public/${file}`);
			expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
			expect(png.subarray(12, 16).toString()).toBe("IHDR");
			expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
		},
	);
});
