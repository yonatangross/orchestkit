// The filter chips are links: the active one is marked with aria-current.
// aria-pressed on a link is a critical axe violation (aria-allowed-attr).

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LibraryEnhancer } from "@/components/library-enhancer";

describe("LibraryEnhancer", () => {
	it("marks the active chips with aria-current and never sets aria-pressed", () => {
		const { container } = render(
			<>
				<section id="library">
					<a href="#kind-all" data-lib-kind="all">All</a>
					<a href="#kind-agent" data-lib-kind="agent">Agents</a>
					<a href="#library-list" data-lib-station-all="">All stations</a>
					<ul id="library-list" />
				</section>
				<LibraryEnhancer />
			</>,
		);
		const chip = (selector: string) => container.querySelector(selector);

		expect(chip('[data-lib-kind="all"]')?.getAttribute("aria-current")).toBe("true");
		expect(chip('[data-lib-kind="agent"]')?.hasAttribute("aria-current")).toBe(false);
		expect(chip("[data-lib-station-all]")?.getAttribute("aria-current")).toBe("true");
		expect(container.querySelectorAll("a[aria-pressed]")).toHaveLength(0);
	});
});
