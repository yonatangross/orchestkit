// The privacy notice lists the local files that OrchestKit skills keep, from lib/plugin-local-files.json.
// This test holds the page to the list.

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PrivacyPage from "@/app/(home)/privacy/page";
import PLUGIN_LOCAL_FILES from "@/lib/plugin-local-files.json";

function pageText(): string {
	const { container } = render(<PrivacyPage />);
	return (container.textContent ?? "").replace(/\s+/g, " ");
}

describe("/privacy lists the plugin's local files", () => {
	it("renders every file with its path, contents, trigger and lifetime", () => {
		const t = pageText();
		expect(PLUGIN_LOCAL_FILES.files.length).toBeGreaterThan(0);
		// src/skills/memory/scripts/handoff-file.mjs writes this one.
		expect(t).toContain("ork-handoff.md");
		for (const f of PLUGIN_LOCAL_FILES.files) {
			for (const field of [f.path, f.contents, f.when, f.lifetime]) {
				expect(t, f.path).toContain(field.replace(/\s+/g, " "));
			}
		}
	});

	it("says that nothing of the plugin writes on its own", () => {
		const t = pageText();
		expect(t).toContain("OrchestKit has no hooks since 13.0.0");
		expect(t).toContain("The plugin ships no MCP servers");
		expect(t).not.toMatch(/mcp_output_redaction|mcp_keep_secret_results/);
	});
});
