"use client";

import { useEffect } from "react";

/**
 * Fumadocs renders the mobile TOC bar as a <header> outside every sectioning
 * element, so axe and screen readers count it as a second site banner below
 * xl. It is a toolbar holding the "Table of contents" toggle inside the
 * navigation landmark we give its container, so drop the implicit banner role.
 * Fumadocs also renders two stacked label spans inside the toggle and hides
 * the inactive one with opacity-0, which leaves both texts in the button's
 * accessible name. Keep only the visible span exposed to assistive tech.
 * Fumadocs exposes no prop for these elements. Renders nothing.
 */
export function TocPopoverRole() {
	useEffect(() => {
		document.querySelector("[data-toc-popover] > header")?.setAttribute("role", "none");
		const trigger = document.querySelector("[data-toc-popover-trigger]");
		if (!trigger) return;

		// The ring is decoration inside the toggle; its value is not part of the
		// button's name.
		trigger.querySelector('[role="progressbar"]')?.setAttribute("aria-hidden", "true");

		const syncInactiveLabels = () => {
			for (const span of trigger.querySelectorAll(":scope > span > span")) {
				if (span.classList.contains("opacity-0")) {
					span.setAttribute("aria-hidden", "true");
				} else {
					span.removeAttribute("aria-hidden");
				}
			}
		};

		syncInactiveLabels();
		const observer = new MutationObserver(syncInactiveLabels);
		observer.observe(trigger, {
			attributes: true,
			attributeFilter: ["class"],
			childList: true,
			subtree: true,
		});
		return () => observer.disconnect();
	}, []);
	return null;
}
