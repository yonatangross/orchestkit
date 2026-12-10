import { describe, expect, it } from "vitest";
import { siteRedirects } from "../lib/site-redirects.mjs";

describe("redirects for the removed promote-lights mod page", () => {
	const own = siteRedirects().filter((rule) => !("has" in rule));
	const target = (source: string) => own.find((rule) => rule.source === source)?.destination;

	it("sends the page and its slash form to the mods index", () => {
		expect(target("/docs/getting-started/claude-code/mods/promote-lights")).toBe(
			"/docs/getting-started/claude-code/mods",
		);
		expect(target("/docs/getting-started/claude-code/mods/promote-lights/")).toBe(
			"/docs/getting-started/claude-code/mods",
		);
	});

	it("sends the Markdown twin to the mods index twin", () => {
		expect(target("/docs/getting-started/claude-code/mods/promote-lights.md")).toBe(
			"/docs/getting-started/claude-code/mods.md",
		);
	});
});
