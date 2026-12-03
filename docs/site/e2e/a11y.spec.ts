import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Accessibility gate: axe-core in a real browser, WCAG 2.0, 2.1 and 2.2 A and
 * AA rules, color contrast included. A serious or critical violation fails the
 * run. Moderate and minor findings are not gated here.
 *
 * A pass here is not a conformance claim: axe finds only part of WCAG. The
 * /accessibility page lists these routes, so change both together.
 */
const ROUTES = [
	"/",
	"/changelog",
	"/community",
	"/about",
	"/privacy",
	"/terms",
	"/accessibility",
	"/docs/foundations/overview",
];

async function blockingViolations(page: Page, path: string) {
	// Entrance animations hold text at partial opacity; reduced motion shows
	// the final colors, so contrast is measured on what stays.
	await page.emulateMedia({ reducedMotion: "reduce" });
	const response = await page.goto(path, { waitUntil: "load", timeout: 90_000 });
	expect(response?.status(), path).toBe(200);
	await expect(page.locator("h1").first()).toBeVisible();
	// The home library sets ARIA states only once its client layer has mounted.
	if (path === "/") await expect(page.locator("#library.lib-js")).toHaveCount(1);

	const { violations } = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		// The Next.js dev overlay is not part of the site.
		.exclude("nextjs-portal")
		.analyze();
	return violations
		.filter((v) => v.impact === "serious" || v.impact === "critical")
		.map((v) => ({
			id: v.id,
			impact: v.impact,
			nodes: v.nodes.length,
			targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
		}));
}

/**
 * Animations that move on their own clock. Scroll timeline animations (the
 * wide table shadows) stay "running" but only change while the reader scrolls,
 * so they are not counted.
 */
function runningTimedAnimations(page: Page) {
	return page.evaluate(() =>
		document
			.getAnimations()
			.filter((a) => a.playState === "running" && a.timeline instanceof DocumentTimeline)
			.map((a) => a.id || (a as CSSAnimation).animationName || "transition"),
	);
}

test.describe("a11y axe", () => {
	// `next dev` compiles a route on its first request.
	test.describe.configure({ timeout: 120_000 });

	for (const path of ROUTES) {
		test(`a11y: no serious or critical axe violation on ${path}`, async ({ page }) => {
			expect(await blockingViolations(page, path)).toEqual([]);
		});
	}

	test("a11y: no serious or critical axe violation on a docs page at 390 wide", async ({ page }) => {
		// The table of contents toggle only renders below xl.
		await page.setViewportSize({ width: 390, height: 844 });
		expect(await blockingViolations(page, "/docs/foundations/overview")).toEqual([]);

		const trigger = page.locator("[data-toc-popover-trigger]");
		const labels = trigger.locator(":scope > span > span");
		const pageLabel = labels.nth(0);
		const headingLabel = labels.nth(1);

		// Scroll to a heading so the active heading replaces the page title in the toggle.
		const targetHeading = page.locator("article h2[id]").first();
		await targetHeading.scrollIntoViewIfNeeded();
		await expect(pageLabel).toHaveAttribute("aria-hidden", "true");
		await expect(headingLabel).not.toHaveAttribute("aria-hidden", "true");
		const activeHeadingText = (await headingLabel.textContent())?.trim() ?? "";
		expect(activeHeadingText.length).toBeGreaterThan(0);
		await expect(trigger).toHaveAccessibleName(activeHeadingText);

		// Opening the toggle restores the page title and hides the heading label.
		await trigger.click();
		await expect(trigger).toHaveAttribute("aria-expanded", "true");
		await expect(pageLabel).not.toHaveAttribute("aria-hidden", "true");
		await expect(headingLabel).toHaveAttribute("aria-hidden", "true");
		const pageTitleText = (await pageLabel.textContent())?.trim() ?? "";
		expect(pageTitleText.length).toBeGreaterThan(0);
		await expect(trigger).toHaveAccessibleName(pageTitleText);
	});

	for (const path of ["/", "/docs/foundations/overview"]) {
		test(`a11y: reduced motion leaves no timed animation running on ${path}`, async ({ page }) => {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.goto(path, { waitUntil: "load", timeout: 90_000 });
			await expect(page.locator("h1").first()).toBeVisible();
			await expect.poll(() => runningTimedAnimations(page)).toEqual([]);
			// The positive control: the same count sees an animation that does run.
			await page.evaluate(() => {
				document.body.animate([{ opacity: 1 }, { opacity: 0.99 }], {
					id: "a11y-control",
					duration: 60_000,
				});
			});
			expect(await runningTimedAnimations(page)).toEqual(["a11y-control"]);
		});
	}

	test("a11y: the footer links the statement and a nav menu opens by keyboard", async ({ page }) => {
		await page.goto("/about", { waitUntil: "load", timeout: 90_000 });
		await expect(
			page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Accessibility" }),
		).toHaveAttribute("href", "/accessibility");

		const trigger = page.locator("#nd-nav").getByRole("button", { name: "Docs", exact: true });
		// A press before hydration does nothing, so retry until the menu is open.
		await expect(async () => {
			await trigger.focus();
			await page.keyboard.press("Enter");
			await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
		}).toPass();
		await expect(page.getByRole("link", { name: /^Overview/ }).first()).toBeVisible();
	});
});
