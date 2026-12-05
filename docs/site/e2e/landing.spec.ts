import { test, expect } from '@playwright/test';
import { CHANGELOG_ENTRIES } from '../lib/generated/changelog-data';
import { LIBRARY_COUNTS } from '../lib/generated/library-data';

/**
 * E2E coverage for the catalog-first landing page.
 * Runs against `next dev` via the playwright.config webServer block.
 *
 * Coverage scope:
 *   - Hero structure + brand copy
 *   - Library section (one link per catalog item, kind segment, station filters)
 *   - Eight recipe cards
 *   - Changelog What's new strip
 *   - Mobile viewport stacks correctly
 *   - Real GitHub stars rendered or graceful fallback
 *   - CSS variables resolve to colors (no missing tokens)
 */

test.describe('Landing hero', () => {
  test('hero renders with brand headline + CTAs', async ({ page }) => {
    await page.goto('/');

    await expect(page.locator('h1', { hasText: 'Start shipping.' })).toBeVisible();
    await expect(page.locator('h1', { hasText: 'Stop explaining your stack.' })).toBeVisible();

    await expect(page.getByRole('link', { name: /get started/i }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: /One request, \/ork:implement/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /join the whatsapp community/i })).toHaveAttribute(
      'href',
      '/community',
    );
    await expect(page.getByRole('navigation', { name: /install by host/i })).toBeVisible();
  });

  test('hero art fills its half beside the copy on desktop and spans the width above it on a phone', async ({ page }) => {
    // Pin the stored theme: emulateMedia is a no-op under defaultTheme "dark".
    await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const art = page.locator('.home-hero-art');
    await expect(art).toBeVisible();
    const desktop = await art.evaluate((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        position: cs.position,
        widthPct: Math.round((r.width / window.innerWidth) * 100),
        width: r.width,
        height: r.height,
        right: r.right,
        mask: cs.maskImage || (cs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage || '',
        blend: cs.mixBlendMode,
      };
    });
    // In flow (grid column 2). Absolute left column 2 empty beside a copy
    // column ~600px taller than the art (operator report 2026-09-25).
    expect(desktop.position).toBe('relative');
    // Fills its half and runs to the viewport edge (operator, 2026-12-01).
    expect(desktop.widthPct).toBeGreaterThanOrEqual(52);
    expect(desktop.widthPct).toBeLessThanOrEqual(65);
    expect(desktop.right).toBeGreaterThanOrEqual(1440 - 1);
    // Feathered outer edges over a transparent backdrop, no blend box.
    expect(desktop.mask).toMatch(/linear-gradient/);
    expect(desktop.blend).toBe('normal');
    // Both layers are cropped to the scene, 1608x1060 (~1.52). Full-column
    // stretch + cover cropped the conductor (~2x zoom, #4345). Height must
    // track width at that ratio, not the tall copy column.
    expect(desktop.height).toBeGreaterThan(500);
    const expectedH = desktop.width * (1060 / 1608);
    expect(Math.abs(desktop.height - expectedH)).toBeLessThan(12);

    // Mockup caps display at 4.25rem so the headline is 3 lines at 1440.
    const h1Lines = await page.locator('#hero-heading').evaluate((el) => {
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight);
      if (!Number.isFinite(lh) || lh <= 0) return -1;
      return Math.round(el.getBoundingClientRect().height / lh);
    });
    expect(h1Lines).toBe(3);

    // Art sits beside the headline and the install block, and the install box
    // (host chips + that host's command) is inside the copy column, under the
    // headline, so nothing leaves the right side bare.
    const anchor = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)?.getBoundingClientRect();
      const art = box('.home-hero-art');
      const h1 = box('#hero-heading');
      const copy = box('.home-hero-copy');
      const install = box('[data-hero-install]');
      if (!art || !h1 || !copy || !install) return null;
      return { art, h1, copy, install };
    });
    expect(anchor).not.toBeNull();
    const { art: a, h1, copy, install } = anchor!;
    expect(a.top).toBeLessThan(h1.bottom);
    const artMid = (a.top + a.bottom) / 2;
    expect(artMid).toBeGreaterThan(copy.top);
    expect(artMid).toBeLessThan(copy.bottom);
    expect(install.top).toBeGreaterThan(h1.bottom);
    // Row 2 (.home-hero-copy-actions) spans both columns: the install card sits
    // in column 2 and can extend below row-1 .home-hero-copy (mockup.html).

    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await art.evaluate((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        position: cs.position,
        left: r.left,
        width: r.width,
        height: r.height,
        top: r.top,
        bottom: r.bottom,
      };
    });
    const h1Top = await page.locator('#hero-heading').evaluate((el) => el.getBoundingClientRect().top);
    const installTop = await page.locator('[data-hero-install]').evaluate((el) => el.getBoundingClientRect().top);
    expect(mobile.position).toBe('relative');
    // Edge to edge, above the headline (operator, 2026-12-01).
    expect(Math.abs(mobile.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(mobile.width - 390)).toBeLessThanOrEqual(1);
    expect(mobile.height).toBeGreaterThanOrEqual(300);
    expect(mobile.top).toBeLessThan(h1Top);
    // The headline starts below the art, so no text sits on the scene.
    expect(h1Top).toBeGreaterThanOrEqual(mobile.bottom - 1);
    expect(installTop).toBeGreaterThan(h1Top);
  });

  for (const width of [1280, 1575, 2000]) {
    test(`hero art sits right beside the copy in dark at ${width}px`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/');
      const box = await page.evaluate(() => {
        const art = document.querySelector('.home-hero-art')!.getBoundingClientRect();
        const copy = document.querySelector('.home-hero-copy')!.getBoundingClientRect();
        return {
          gap: art.left - copy.right,
          width: art.width,
          scroll: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      // A source 44% black on the left plus a box that grew with the
      // viewport put the conductor ~490px from the headline at 2000px
      // (operator, 2026-09-25). The art now starts at the copy: at most one
      // column gap after it, and no further in than its faded edge.
      expect(box.gap).toBeGreaterThanOrEqual(-70);
      expect(box.gap).toBeLessThanOrEqual(40);
      // Capped, so the scene cannot grow without bound on a wide screen.
      expect(box.width).toBeLessThanOrEqual(921);
      // Running to the viewport edge adds no sideways scroll.
      expect(box.scroll).toBeLessThanOrEqual(1);
    });
  }

  test('light theme shows the light art, never the dark night scene', async ({ page }) => {
    // defaultTheme is "dark" (app/layout.tsx), so pick light the way the
    // theme switch does rather than through prefers-color-scheme.
    await page.addInitScript(() => localStorage.setItem('theme', 'light'));
    await page.setViewportSize({ width: 1575, height: 900 });
    await page.goto('/');
    // Let the 900ms entrance keyframe finish before reading opacity.
    await page.waitForTimeout(1200);
    const layers = await page.evaluate(() => {
      const op = (s: string) => Number(getComputedStyle(document.querySelector(s)!).opacity);
      const art = getComputedStyle(document.querySelector('.home-hero-art')!);
      return {
        light: op('.home-hero-art-light'),
        dark: op('.home-hero-art-dark'),
        mask: art.maskImage || (art as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage || 'none',
      };
    });
    expect(layers.light).toBe(1);
    expect(layers.dark).toBe(0);
    expect(layers.mask).toMatch(/linear-gradient/);
  });

  test('theme switch runs the circle reveal and the art entrance', async ({ page, browserName }) => {
    await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    await page.setViewportSize({ width: 1575, height: 900 });
    await page.goto('/');
    // Wait for hydration (the toggle's handler) and for the page-load entrance
    // to finish, so any hero-art-in seen below comes from the switch itself.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);
    const clicked = await page.evaluate(() => {
      const button = document.querySelector('[data-theme-toggle] button[aria-label="Light"]') as HTMLButtonElement | null;
      if (!button || typeof document.startViewTransition !== 'function') return false;
      // Record animation starts instead of sampling getAnimations at a fixed
      // time. On a slow CI runner the view transition's ready resolves ~550ms
      // after the click and the reveal starts ~780ms after (measured at 6x CPU
      // throttle), so a 60ms sample saw only hero-art-in (run 36131202725).
      const seen = new Set<string>();
      (window as unknown as { __themeAnims: Set<string> }).__themeAnims = seen;
      document.documentElement.addEventListener('animationstart', (e) => seen.add(e.animationName), true);
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      button.click();
      return true;
    });
    test.skip(!clicked, 'no View Transitions API in this browser');
    // WebKit (the iPhone project) switches the theme but its view-transition
    // pseudo animations are not observable here, so the reveal is asserted in
    // Chromium only.
    const expected = browserName === 'chromium' ? ['hero-art-in', 'theme-reveal'] : ['hero-art-in'];
    await page.waitForFunction(
      (names) => {
        const seen = (window as unknown as { __themeAnims?: Set<string> }).__themeAnims;
        return !!seen && names.every((n) => seen.has(n));
      },
      expected,
      { timeout: 5000 },
    );
  });

  test('proof strip shows GitHub stars (real number or fallback)', async ({ page }) => {
    await page.goto('/');

    const proof = page.locator(
      '.home-hero-proof a[href="https://github.com/yonatangross/orchestkit"]',
    );
    await expect(proof).toBeVisible();
    const text = (await proof.innerText()).trim();
    expect(
      /\d+(\.\d+)?k?\s+stars?/.test(text) || /Star on GitHub/.test(text),
      `proof strip text was: "${text}"`,
    ).toBeTruthy();
  });
});

test.describe('Landing library catalog', () => {
  test('every item is a link and the counts show', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: /One request, \/ork:implement/ })).toBeVisible();
    await expect(page.locator('#library #library-list li a')).toHaveCount(LIBRARY_COUNTS.items);
    await expect(page.locator('#library [data-lib-count]')).toHaveText(`${LIBRARY_COUNTS.items} of ${LIBRARY_COUNTS.items}`);
    await expect(page.getByRole('group', { name: 'Kind' })).toBeVisible();
  });

  test('the Agents segment shows only agents', async ({ page }) => {
    await page.goto('/');
    // A click before the client starts follows the no-JS #kind-agent hash, which the
    // enhancer then resets on mount. Wait for its mark, as library-terminal.spec does.
    await expect(page.locator('#library.lib-js')).toHaveCount(1);
    const agents = page.getByRole('group', { name: 'Kind' }).getByRole('link', { name: /Agents/ });
    await agents.click();
    await expect(agents).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#library .lib-row:visible')).toHaveCount(LIBRARY_COUNTS.agents);
    await expect(page.locator('#library [data-lib-count]')).toHaveText(`${LIBRARY_COUNTS.agents} of ${LIBRARY_COUNTS.items}`);
  });
});

test.describe('Landing cookbook recipes', () => {
  test('all 8 recipe cards render with command footer', async ({ page }) => {
    await page.goto('/');

    // exact: a release-notes card titled "home cookbook, ..." also matches a
    // substring name and trips strict mode (release PR #5599).
    await expect(page.getByRole('heading', { name: 'Cookbook', exact: true })).toBeVisible();

    const titles = [
      'Implement a feature',
      'Claude Design → PR',
      'Review a PR',
      'Fix a GitHub issue',
      'Task management',
      'Set up memory',
      'Create a demo video',
      'Security audit',
    ];
    for (const t of titles) {
      await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
    }

    // exact: match the card's command footer only, not skill descriptions that mention it
    await expect(page.getByText('/ork:design-to-code ship', { exact: true })).toBeVisible();
  });
});

test.describe('Landing changelog', () => {
  test('whats new strip and changelog nav exist', async ({ page }) => {
    await page.goto('/');

    // exact: release cards on the strip render as <h3>, and a release note that
    // says "What's new page" (#4728, beta.173) made the substring match find 2 headings.
    await expect(page.getByRole('heading', { name: "What's new", exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /Full changelog/i })).toBeVisible();

    await page.goto('/changelog');
    await expect(page.getByRole('heading', { name: 'Changelog' })).toBeVisible();
    // .first(): the legend chip; the release-mix diagram renders the same words
    // asynchronously, which made this a strict-mode race.
    await expect(page.getByText('new capability').first()).toBeVisible();
    // RecentVersions links the newest releases by anchor. Assert the newest
    // one from the generated data: a hard-coded 10.0.0-beta.N pattern broke
    // once six stable releases pushed the last beta out of the window (#4900).
    const newest = CHANGELOG_ENTRIES[0].version;
    await expect(page.locator(`a[href="#${newest}"]`).first()).toBeVisible();
  });
});

test.describe('Landing design tokens (no missing CSS variables)', () => {
  test('hero foreground resolves to a real color (token defined)', async ({ page }) => {
    await page.goto('/');

    const h1 = page.locator('h1').first();
    const color = await h1.evaluate((el) => getComputedStyle(el).color);
    expect(color).toMatch(/^(rgb|oklch|lab|color|hwb|hsl)\(/);
    expect(color).not.toMatch(/rgba?\(0,\s*0,\s*0,\s*0\)/);
  });

  test('Get started CTA uses the primary filled button tokens', async ({ page }) => {
    await page.goto('/');

    // mockup.html: .s-btn.pri is a filled primary button (--primary bg,
    // primary-foreground ink), matching .home-hero-btn-primary on the page.
    const cta = page.getByRole('link', { name: /get started/i }).first();
    await expect(cta).toHaveClass(/home-hero-btn-primary/);
    const { color, background, expectedColor, expectedBg } = await cta.evaluate((el) => {
      const probe = document.createElement('a');
      probe.className = 'home-hero-btn home-hero-btn-primary';
      document.body.appendChild(probe);
      const probeCs = getComputedStyle(probe);
      const expectedColor = probeCs.color;
      const expectedBg = probeCs.backgroundColor;
      probe.remove();
      const cs = getComputedStyle(el);
      return {
        color: cs.color,
        background: cs.backgroundColor,
        expectedColor,
        expectedBg,
      };
    });
    expect(expectedColor).toMatch(/^(rgb|oklch|lab|color|hwb|hsl)\(/);
    expect(expectedBg).toMatch(/^(rgb|oklch|lab|color|hwb|hsl)\(/);
    expect(expectedColor).not.toMatch(/rgba?\(0,\s*0,\s*0,\s*0\)/);
    expect(expectedBg).not.toMatch(/rgba?\(0,\s*0,\s*0,\s*0\)/);
    expect(color).toBe(expectedColor);
    expect(background).toBe(expectedBg);
  });
});

test.describe('Landing mobile viewport (project: chromium-mobile)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1280) > 600, 'mobile-only');

  test('layout stacks without horizontal overflow', async ({ page }) => {
    await page.goto('/');

    const overflow = await page.evaluate(
      () => document.body.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);

    await expect(page.getByRole('link', { name: /get started/i })).toBeVisible();
  });
});
