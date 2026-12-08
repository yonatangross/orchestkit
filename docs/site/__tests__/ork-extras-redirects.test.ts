import { describe, expect, it } from "vitest";
import { siteRedirects } from "../lib/site-redirects.mjs";

describe("redirects for the removed ork-extras guide", () => {
	const own = siteRedirects().filter((rule) => !("has" in rule));
	const target = (source: string) => own.find((rule) => rule.source === source)?.destination;

	it("sends the page and its slash form to installation", () => {
		expect(target("/docs/getting-started/ork-extras")).toBe("/docs/getting-started/installation");
		expect(target("/docs/getting-started/ork-extras/")).toBe("/docs/getting-started/installation");
	});

	it("sends the Markdown twin to the installation twin", () => {
		expect(target("/docs/getting-started/ork-extras.md")).toBe("/docs/getting-started/installation.md");
	});
});
