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

// CI picks tests here with --grep "Landing|...", so the describe title has to
// keep that word.
test.describe('Landing first screen and header', () => {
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

  // The home header links only fit from 768px. Below that the menu holds them,
  // and it has to be usable by keyboard while the consent card is still there.
  for (const path of ['/', '/contact', '/changelog']) {
    for (const width of [639, 640, 767]) {
      test(`${width} ${path}: search and menu stay on screen, Tab shows every link`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        // The dev server's own badge floats above every page; it is not ours.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

        const nav = page.locator('#nd-nav');
        const card = page.getByTestId('analytics-consent-card');
        const menu = nav.getByRole('button', { name: 'Toggle Menu' });
        await expect(card).toBeVisible();
        await expect(nav.locator('[data-search]:visible')).toBeInViewport({ ratio: 1 });
        await expect(menu).toBeInViewport({ ratio: 1 });
        await expect(nav.getByRole('link', { name: 'Changelog' })).toBeHidden();

        await menu.focus();
        await page.keyboard.press('Enter');
        await expect(nav.getByRole('link', { name: 'About' })).toBeAttached();

        const seen: string[] = [];
        for (let i = 0; i < 60; i++) {
          await page.keyboard.press('Tab');
          // Poll: the menu animates open and scrolls a focused link into view.
          const link = () =>
            page.evaluate(() => {
              const el = document.activeElement as HTMLElement;
              const header = document.querySelector('#nd-nav')!;
              if (el.tagName !== 'A' || !header.contains(el)) return null;
              const r = el.getBoundingClientRect();
              const onTop = [r.top + 2, r.top + r.height / 2, r.bottom - 2].every((y) =>
                el.contains(document.elementFromPoint(r.left + r.width / 2, y)),
              );
              return { href: el.getAttribute('href')! + ' ' + el.textContent, onTop };
            });
          const first = await link();
          if (!first) break;
          await expect.poll(async () => (await link())?.onTop, { message: first.href }).toBe(true);
          seen.push(first.href);
        }
        // Docs 10, Cookbook 8, Reference 6, three plain links and GitHub.
        expect(new Set(seen).size).toBeGreaterThanOrEqual(28);
        expect(seen.some((s) => s.startsWith('/about'))).toBe(true);

        await menu.focus();
        await page.keyboard.press('Escape');
        await expect(nav.getByRole('link', { name: 'About' })).toBeHidden();
        // Closed again: the card is back on top, still unanswered.
        await expect
          .poll(() =>
            card.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            }),
          )
          .toBe(true);
      });
    }
  }

  test('768: the links are in the header', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 844 });
    await page.goto('/contact');
    const nav = page.locator('#nd-nav');
    await expect(nav.getByRole('link', { name: 'Changelog' })).toBeInViewport({ ratio: 1 });
    await expect(nav.locator('[data-search]:visible')).toBeInViewport({ ratio: 1 });
  });

  for (const width of [640, 767]) {
    test(`${width}: Humans and Agents keep their own row under the home header`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      const menu = await page.locator('#nd-nav').getByRole('button', { name: 'Toggle Menu' }).boundingBox();
      const toggle = await page.getByRole('radiogroup', { name: 'Who is reading this page' }).boundingBox();
      expect(toggle!.y).toBeGreaterThanOrEqual(menu!.y + menu!.height);
    });
  }
});
