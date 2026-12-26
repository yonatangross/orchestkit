import { expect, test } from '@playwright/test';

// First visit: no stored choice, so the analytics consent banner shows. It must
// not take over the first screen (Yonatan, 16.11.2026: at 1440 it covered the
// lower third of the library terminal, at 390 about half the screen). The
// approved look stays: a solid card, Decline and Allow equally easy, the
// "Privacy notice" link, no overlay (approved-design/consent-banner-*.txt).
test.describe('Landing consent banner, first visit', () => {
  for (const vp of [
    { width: 1440, height: 900, maxHeight: 80 },
    { width: 390, height: 844, maxHeight: Math.round(844 * 0.24) },
  ]) {
    test(`${vp.width}: a slim card that leaves the first screen readable`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/');
      const card = page.getByTestId('analytics-consent-card');
      await expect(card).toBeVisible();

      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeLessThanOrEqual(vp.maxHeight);

      // Decline and Allow stay the same size, so declining is as easy as allowing.
      const decline = await page.getByRole('button', { name: 'Decline' }).boundingBox();
      const allow = await page.getByRole('button', { name: 'Allow analytics' }).boundingBox();
      expect(decline).not.toBeNull();
      expect(allow).not.toBeNull();
      expect(Math.abs(decline!.height - allow!.height)).toBeLessThanOrEqual(1);
      expect(decline!.height).toBeGreaterThanOrEqual(vp.width < 640 ? 44 : 40);
      await expect(page.getByRole('link', { name: 'Privacy notice' })).toBeVisible();

      // Non-modal: the page outside the card is still clickable.
      await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
    });
  }
});

// The card sits over the bottom of a first visit. The main button has to end
// above it, without answering for the visitor.
test('390: "Get started" is clear of the consent card before any answer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const card = await page.getByTestId('analytics-consent-card').boundingBox();
  const start = await page.locator('.home-hero').getByRole('link', { name: 'Get started' }).boundingBox();
  expect(card).not.toBeNull();
  expect(start).not.toBeNull();
  expect(start!.y + start!.height).toBeLessThanOrEqual(card!.y);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => /consent/i.test(k)))).toEqual([]);
});

test('390: the contact page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/contact');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

// The home header links only fit from 768px. Below that the menu holds them.
for (const width of [640, 767, 768]) {
  test(`${width}: search and menu stay on screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/contact');
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const nav = page.locator('#nd-nav');
    const links = nav.getByRole('link', { name: 'Changelog' });
    const menu = nav.getByRole('button', { name: 'Toggle Menu' });
    await expect(menu).toBeInViewport({ ratio: 1 });
    if (width < 768) {
      await expect(links).toBeHidden();
      await menu.click();
      await expect(links).toBeVisible();
      // The top of the list must be on screen, not pushed above it.
      await expect(nav.getByRole('link', { name: /^Get started/ })).toBeInViewport({ ratio: 1 });
      await nav.getByRole('link', { name: /^Get started/ }).click({ trial: true });
      // And the end of it scrolls into reach.
      await nav.getByRole('link', { name: 'About' }).click({ trial: true });
    } else {
      await expect(links).toBeInViewport({ ratio: 1 });
    }
  });
}

for (const width of [640, 767]) {
  test(`${width}: Humans and Agents keep their own row under the home header`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    const menu = await page.locator('#nd-nav').getByRole('button', { name: 'Toggle Menu' }).boundingBox();
    const toggle = await page.getByRole('radiogroup', { name: 'Who is reading this page' }).boundingBox();
    expect(toggle!.y).toBeGreaterThanOrEqual(menu!.y + menu!.height);
  });
}
