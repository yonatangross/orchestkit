// The statement is a legal text: these pin the maintainer's picks so a copy
// edit cannot turn partial conformance into a claim or drop the contact.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AccessibilityPage, { metadata } from "@/app/(home)/accessibility/page";
import { SITE } from "@/lib/constants";
import { STATIC_PAGES } from "@/lib/static-pages";

describe("/accessibility", () => {
	it("has its title, canonical URL and sitemap entry", () => {
		expect(metadata.title).toBe("Accessibility statement");
		expect(metadata.alternates?.canonical).toBe(`${SITE.domain}/accessibility`);
		expect(STATIC_PAGES).toContain("/accessibility");
	});

	it("claims partial conformance only, dated, with the planned manual check", () => {
		const { container } = render(<AccessibilityPage />);
		const text = (container.textContent ?? "").replace(/\s+/g, " ");
		expect(text).toContain("partially conforms to Israeli Standard IS 5568 part 1");
		expect(text).not.toMatch(/fully conforms|exempt|coordinator/i);
		expect(text).toMatch(/keyboard only and with screen readers is planned and has not been done/);
		expect(container.querySelector("time")?.getAttribute("dateTime")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it("gives the contact, the response time and says the service is online only", () => {
		const { container } = render(<AccessibilityPage />);
		const text = (container.textContent ?? "").replace(/\s+/g, " ");
		expect(screen.getByRole("link", { name: "hi@yonyon.ai" }).getAttribute("href")).toBe("mailto:hi@yonyon.ai");
		expect(screen.getByRole("link", { name: "+972 55-291-4940" }).getAttribute("href")).toBe("tel:+972552914940");
		expect(text).toContain("We respond within 7 business days.");
		expect(text).toContain("there is no in-person service");
	});
});
