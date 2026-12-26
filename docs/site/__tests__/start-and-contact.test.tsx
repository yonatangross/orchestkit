import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ContactPage from "@/app/(home)/contact/page";
import { SITE } from "@/lib/constants";
import { readDocBody } from "@/lib/docs-content";
import { hostInstallMarkdown } from "@/lib/host-installs";

// readDocBody reads the .mdx file itself; the built page tree is not needed.
vi.mock("@/lib/source", () => ({ source: {} }));

afterEach(cleanup);

describe("contact page", () => {
	it("offers the mail address next to GitHub", () => {
		render(<ContactPage />);
		const link = screen.getByRole("link", { name: "hi@yonyon.ai" });
		expect(link.getAttribute("href")).toBe("mailto:hi@yonyon.ai");
	});

	it("lets the long issues address wrap on a phone", () => {
		render(<ContactPage />);
		const link = screen.getByRole("link", { name: `${SITE.github}/issues` });
		expect(link.className).toContain("overflow-wrap:anywhere");
	});
});

describe("first 10 minutes guide", () => {
	it("gives the install command before the first check, also as Markdown", async () => {
		const body = await readDocBody(["getting-started", "first-10-minutes"]);
		expect(body).toContain(SITE.installCommand);
		expect(body!.indexOf(SITE.installCommand)).toBeLessThan(body!.indexOf("/ork:doctor"));
		expect(body).not.toContain("<HostInstall");
		expect(body).not.toContain("After installing");
	});

	it("leaves an unknown host tag alone", () => {
		expect(hostInstallMarkdown("nope")).toBeNull();
	});
});
