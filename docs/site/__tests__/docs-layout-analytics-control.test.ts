import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The docs pages use the fumadocs layout, not the site footer, so the Stop
// analytics control has to be mounted in that layout (privacy page promises it
// "in the footer of any page"). A source check: the layout needs the full
// fumadocs tree to render.
describe("docs layout carries the Stop analytics control", () => {
	const source = readFileSync(join(__dirname, "../app/docs/layout.tsx"), "utf8");
	it("imports and renders AnalyticsChoiceControl", () => {
		expect(source).toContain(
			'import { AnalyticsChoiceControl } from "@/components/analytics-choice-control";',
		);
		expect(source).toContain("<AnalyticsChoiceControl />");
	});
});
