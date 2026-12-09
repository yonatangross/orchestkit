// The privacy notice names the site's own first-party counts and says what each
// form carries. The facts come from the code (lib/analytics-consent-gate.ts,
// lib/search-beacon.ts, lib/analytics-server.ts); this pins the page to them.

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PrivacyPage from "@/app/(home)/privacy/page";

function pageText(): string {
	const { container } = render(<PrivacyPage />);
	return (container.textContent ?? "").replace(/\s+/g, " ");
}

describe("/privacy names the first-party stream", () => {
	it("has its own section and names the address and the database", () => {
		const t = pageText();
		expect(t).toContain("The site's own usage counts (our database)");
		expect(t).toContain("/api/analytics");
		expect(t).toContain("stored in our own database");
	});

	it("says what the anonymous form carries and what it drops", () => {
		const t = pageText();
		expect(t).toContain("Before you choose, and after Decline");
		expect(t).toContain("Your IP address, country and browser string are removed");
		expect(t).toContain("What you typed in a search stays in your browser");
	});

	it("says what Allow adds, and how to go back", () => {
		const t = pageText();
		expect(t).toContain("After you allow analytics");
		for (const field of ["salted hash of your IP address", "your country", "your browser string", "hq_ref"]) {
			expect(t, field).toContain(field);
		}
		expect(t).toContain("press Decline");
	});

	it("names the two streams that do not follow the split, and the retention gap", () => {
		const t = pageText();
		expect(t).toContain("Page error reports");
		expect(t).toContain("counted on the server, which cannot see your banner choice");
		expect(t).toContain("does not state a period");
	});

	it("control: a page without the section fails the same check", () => {
		expect(() => expect("The documentation site only.").toContain("/api/analytics")).toThrow();
	});
});
