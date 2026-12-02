// Fumadocs hides the inactive label span inside the mobile TOC trigger with
// opacity-0, which leaves hidden text in the button's accessible name.
// TocPopoverRole mirrors opacity-0 to aria-hidden="true" as scroll/open state changes.

import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TocPopoverRole } from "@/components/toc-popover-role";

describe("TocPopoverRole", () => {
	it("drops the mobile TOC banner role, hides the progress ring, and tracks inactive label spans", async () => {
		const { container } = render(
			<>
				<div data-toc-popover="">
					<header>
						<button type="button" data-toc-popover-trigger="" title="Table of contents">
							<svg role="progressbar" aria-valuenow={0.5} />
							<span className="grid flex-1">
								<span data-label="page" className="truncate">
									What is OrchestKit?
								</span>
								<span data-label="heading" className="truncate opacity-0 translate-y-full">
									How It Works
								</span>
							</span>
						</button>
					</header>
				</div>
				<TocPopoverRole />
			</>,
		);

		const header = container.querySelector("[data-toc-popover] > header");
		const ring = container.querySelector('[role="progressbar"]');
		const pageSpan = container.querySelector('[data-label="page"]');
		const headingSpan = container.querySelector('[data-label="heading"]');

		expect(header?.getAttribute("role")).toBe("none");
		expect(ring?.getAttribute("aria-hidden")).toBe("true");
		expect(pageSpan?.hasAttribute("aria-hidden")).toBe(false);
		expect(headingSpan?.getAttribute("aria-hidden")).toBe("true");

		// Simulate scrolling to an active heading while closed: Fumadocs moves opacity-0 to pageSpan.
		pageSpan?.classList.add("opacity-0");
		headingSpan?.classList.remove("opacity-0");

		await waitFor(() => {
			expect(pageSpan?.getAttribute("aria-hidden")).toBe("true");
			expect(headingSpan?.hasAttribute("aria-hidden")).toBe(false);
		});

		// Simulate opening the popover: Fumadocs restores pageSpan and hides headingSpan.
		pageSpan?.classList.remove("opacity-0");
		headingSpan?.classList.add("opacity-0");

		await waitFor(() => {
			expect(pageSpan?.hasAttribute("aria-hidden")).toBe(false);
			expect(headingSpan?.getAttribute("aria-hidden")).toBe("true");
		});
	});
});
