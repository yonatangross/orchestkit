import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ContactPage from "@/app/(home)/contact/page";
import { SITE } from "@/lib/constants";
import { expandMdxForMarkdown, readDocBody, stripFrontmatter } from "@/lib/docs-content";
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

	it("says where each command is typed", async () => {
		const body = (await readDocBody(["getting-started", "first-10-minutes"]))!;
		const at = (text: string) => {
			expect(body).toContain(text);
			return body.indexOf(text);
		};
		expect(at("into your terminal. Then open Claude Code.")).toBeLessThan(at(SITE.installCommand));
		expect(at("typed inside Claude Code, not in the terminal")).toBeLessThan(at("/ork:setup\n"));
		expect(at("In the same Claude Code session, run `/ork:doctor`")).toBeGreaterThan(at("/ork:setup\n"));
		expect(body).not.toMatch(/^import /m);
	});

	it("leaves an unknown host tag alone", () => {
		expect(hostInstallMarkdown("nope")).toBeNull();
	});
});

describe("Markdown of every docs page", () => {
	it("keeps an import that opens a code example at the very top", () => {
		const body = '```ts\nimport { x } from "y";\n```\n\nText.';
		expect(expandMdxForMarkdown(body)).toBe(body);
	});

	const root = join(process.cwd(), "content/docs");
	const pages = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".mdx"));

	it("drops only the import block at the top", async () => {
		let stripped = 0;
		for (const page of pages) {
			const source = stripFrontmatter(readFileSync(join(root, page), "utf8")).trim();
			// Host card tags are expanded on purpose; compare the pages without them.
			if (/<HostInstall(Grid)?\b/.test(source)) continue;
			const slugs = page.replace(/\.mdx$/, "").replace(/(^|\/)index$/, "").split("/").filter(Boolean);
			const out = (await readDocBody(slugs))!;
			expect(source.endsWith(out), page).toBe(true);
			const removed = source.slice(0, source.length - out.length).split("\n").filter((l) => l.trim());
			expect(removed.filter((l) => !l.startsWith("import ")), page).toEqual([]);
			if (removed.length) stripped++;
		}
		expect(stripped).toBeGreaterThan(0);
	});
});
