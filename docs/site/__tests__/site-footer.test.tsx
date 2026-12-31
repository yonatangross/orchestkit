// Footer credit (approved mockup: approved-design/footer-credit-2026-12-05.txt).
// The "Yonyon" link reads YONYON.apex from lib/constants, and the mark next to
// it is decorative, so it stays out of the accessibility tree.

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteFooter } from "@/components/site-footer";
import { YONYON } from "@/lib/constants";

function credit(): HTMLAnchorElement {
	const doc = new DOMParser().parseFromString(renderToStaticMarkup(<SiteFooter />), "text/html");
	const link = Array.from(doc.querySelectorAll("a")).find((a) => a.textContent === YONYON.name);
	if (!link) throw new Error("no Yonyon link in the footer");
	return link;
}

describe("site footer credit", () => {
	it("links Yonyon to YONYON.apex in a new tab", () => {
		const link = credit();
		expect(link.getAttribute("href")).toBe(YONYON.apex);
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
	});

	it("shows the mark before the credit, hidden from assistive tech", () => {
		const svg = credit().closest("footer")?.querySelector("svg");
		expect(svg?.getAttribute("aria-hidden")).toBe("true");
		expect(svg?.getAttribute("width")).toBe("18");
		expect(svg?.querySelector('rect[fill="#c8962f"]')).not.toBeNull();
	});

	it("has one Contact link, to the contact section of yonyon.ai", () => {
		const doc = new DOMParser().parseFromString(renderToStaticMarkup(<SiteFooter />), "text/html");
		const links = Array.from(doc.querySelectorAll('nav[aria-label="Footer"] a')).filter((a) => a.textContent === "Contact");
		expect(links).toHaveLength(1);
		expect(links[0].getAttribute("href")).toBe("https://yonyon.ai/#contact");
		expect(links[0].getAttribute("target")).toBe("_blank");
		expect(links[0].getAttribute("rel")).toBe("noopener noreferrer");
	});

	// The free aiagentsdirectory.com listing requires this badge and a followed
	// link back. Values are the directory's own embed (slug-less "featured" variant).
	it("carries the AI Agents Directory badge as a followed link back", () => {
		const doc = new DOMParser().parseFromString(renderToStaticMarkup(<SiteFooter />), "text/html");
		const link = doc.querySelector('footer a[href="https://aiagentsdirectory.com"]');
		if (!link) throw new Error("no AI Agents Directory badge link in the footer");
		expect(link.getAttribute("target")).toBe("_blank");
		// Exactly "noopener": no nofollow, no noreferrer, so the backlink counts.
		expect(link.getAttribute("rel")).toBe("noopener");
		const img = link.querySelector("img");
		expect(img?.getAttribute("src")).toBe("https://aiagentsdirectory.com/featured-badge.svg?v=2024");
		expect(img?.getAttribute("alt")).toBe("Featured on AI Agents Directory");
		expect(img?.getAttribute("loading")).toBe("lazy");
	});
});
