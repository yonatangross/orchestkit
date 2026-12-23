// The privacy notice lists every local file the plugin writes, from lib/plugin-local-files.json.
// That list is held to the shipped hook code by src/hooks/src/__tests__/build/privacy-write-paths.test.ts;
// this test holds the page to the list.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

	// #5747: the limit is on the encoded hook input, and the page number must match the runner's cap.
	it("states the redaction size limit as the runner enforces it", () => {
		const t = pageText();
		const runner = readFileSync(resolve(__dirname, "../../../src/hooks/bin/run-hook.mjs"), "utf8");
		const cap = /reviewGate \? 16 \* 1024 \* 1024 : (\d+) \* 1024;/.exec(runner);
		expect(cap, "MAX_STDIN_BYTES not found in run-hook.mjs").not.toBeNull();
		expect(t).toContain(`stops reading after the chunk that takes the hook input over ${cap?.[1]} KiB`);
		expect(t).toContain("applies to the whole encoded hook input, not to the tool result alone");
		expect(t).toContain("passes to Claude Code unredacted");
		// The runner keeps the crossing chunk and tries to parse it (refuseOversized), so a complete call over the
		// cap is still redacted: the page must not claim every oversized result is missed.
		expect(runner).toMatch(/input \+= chunk;[\s\S]*?if \(inputBytes > MAX_STDIN_BYTES\)/);
		expect(t).toContain("may pass unredacted");
		expect(t).not.toMatch(/over the limit, the MCP hook does not see the result/);
	});
});
