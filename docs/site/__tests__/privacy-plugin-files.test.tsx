// The privacy notice lists every local file the plugin writes, from lib/plugin-local-files.json.
// That list is held to the shipped hook code by src/hooks/src/__tests__/build/privacy-write-paths.test.ts;
// this test holds the page to the list.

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
		for (const f of PLUGIN_LOCAL_FILES.files) {
			for (const field of [f.path, f.contents, f.when, f.lifetime]) {
				expect(t, f.path).toContain(field.replace(/\s+/g, " "));
			}
		}
	});

	it("says the MCP options are off by default and that no user name is stored", () => {
		const t = pageText();
		expect(t).toContain("mcp_output_redaction");
		expect(t).toContain("mcp_keep_secret_results");
		expect(t).toContain("are off by default");
		expect(t).toContain("does not store your operating system user name");
	});
});
