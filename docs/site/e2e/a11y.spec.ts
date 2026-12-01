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
	});

	for (const path of ["/", "/docs/foundations/overview"]) {
		test(`a11y: reduced motion leaves no CSS animation running on ${path}`, async ({ page }) => {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.goto(path, { waitUntil: "load", timeout: 90_000 });
			await expect(page.locator("h1").first()).toBeVisible();
			await expect
				.poll(() =>
					page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length),
				)
				.toBe(0);
			// The positive control: an element that asks for motion gets none. It
			// also holds when the page happens to have nothing animating.
			const durations = await page.evaluate(() => {
				const probe = document.createElement("div");
				probe.style.animation = "fade-probe 5s infinite";
				probe.style.transition = "opacity 5s";
				document.body.append(probe);
				const style = getComputedStyle(probe);
				const out = {
					animation: Number.parseFloat(style.animationDuration),
					iterations: style.animationIterationCount,
					transition: Number.parseFloat(style.transitionDuration),
				};
				probe.remove();
				return out;
			});
			expect(durations.animation).toBeLessThan(0.001);
			expect(durations.transition).toBeLessThan(0.001);
			expect(durations.iterations).toBe("1");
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
