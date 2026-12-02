// The install and hosts guides render <HostInstallGrid /> on the site. Served
// as Markdown (orchestkit_docs_get, /api/md, llms-full.txt) the tag must become
// real commands, not a literal component name. Reads the real MDX through
// readDocBody, unmocked, per the review that asked for the actual output.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/source", () => ({ source: { getPage: () => undefined } }));

import { readDocBody } from "@/lib/docs-content";

describe("HostInstallGrid in agent-served Markdown", () => {
	it.each([["getting-started", "installation"], ["getting-started", "hosts"]])(
		"expands to real install commands on docs/%s/%s",
		async (...slugs: string[]) => {
			const body = await readDocBody(slugs);
			expect(body).not.toBeNull();
			expect(body).not.toContain("<HostInstallGrid");
			// Every host the grid renders contributes its name and a command.
			for (const name of ["Claude Code", "Cursor", "Codex"]) {
				expect(body).toContain(`### ${name}`);
			}
			// The Claude Code block is the exact clipboard payload: one chained
			// command, no visual `$` prompt to break a paste.
			expect(body).toContain(
				"```\nclaude plugin marketplace add yonatangross/orchestkit && claude plugin install ork@orchestkit\n```",
			);
			expect(body).not.toContain("$ claude plugin");
		},
	);
});
