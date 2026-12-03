// The API policy freezes behavior on pinned versions: /api/v1/mcp keeps the
// pre-deprecation tools/list, including the install picker and host support
// aliases the unversioned catalog no longer advertises. Both surfaces answer
// tools/call for the same names.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/doc-markdown", () => ({ getDocMarkdown: async () => null }));
vi.mock("@/lib/analytics-server", () => ({ reportServerEvents: () => {} }));

function rpc(path: string, method: string, params: Record<string, unknown> = {}) {
	return new Request(`https://orchestkit.dev${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

async function toolNames(path: string): Promise<string[]> {
	const mod =
		path === "/api/v1/mcp"
			? await import("@/app/api/v1/mcp/route")
			: await import("@/app/api/mcp/route");
	const res = await mod.POST(rpc(path, "tools/list"));
	return ((await res.json()).result.tools as { name: string }[]).map((t) => t.name);
}

describe("pinned /api/v1/mcp keeps the pre-deprecation catalog", () => {
	it("lists the install picker and host support aliases", async () => {
		const names = await toolNames("/api/v1/mcp");
		expect(names).toContain("orchestkit_install");
		expect(names).toContain("orchestkit_host_support");
	});

	it("still advertises their UI resources", async () => {
		const { POST } = await import("@/app/api/v1/mcp/route");
		const res = await POST(rpc("/api/v1/mcp", "tools/list"));
		const tools = (await res.json()).result.tools as {
			name: string;
			_meta?: { ui?: { resourceUri?: string } };
		}[];
		for (const name of ["orchestkit_install", "orchestkit_host_support"]) {
			expect(tools.find((t) => t.name === name)?._meta?.ui?.resourceUri).toMatch(/^ui:\/\//);
		}
	});
});

describe("unversioned /api/mcp hides but still serves them", () => {
	it("omits the deprecated aliases from tools/list", async () => {
		const names = await toolNames("/api/mcp");
		expect(names).not.toContain("orchestkit_install");
		expect(names).not.toContain("orchestkit_host_support");
	});

	it.each(["/api/mcp", "/api/v1/mcp"])("answers tools/call for a hidden alias on %s", async (path) => {
		const mod =
			path === "/api/v1/mcp"
				? await import("@/app/api/v1/mcp/route")
				: await import("@/app/api/mcp/route");
		const res = await mod.POST(
			rpc(path, "tools/call", { name: "orchestkit_host_support", arguments: {} }),
		);
		const result = (await res.json()).result;
		expect(result.isError).toBeUndefined();
		expect(result.structuredContent.hosts.length).toBeGreaterThan(0);
	});
});
