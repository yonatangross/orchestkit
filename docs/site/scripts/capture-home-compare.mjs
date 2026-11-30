#!/usr/bin/env node
/**
 * One-shot homepage compare facts for approved-design/compare/home-2026-11-29.
 * Usage: PORT=4458 node scripts/capture-home-compare.mjs
 * Expects `next start` already listening on PORT (default 4458).
 */
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT || 4458);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../approved-design/compare/home-2026-11-29",
);

const cases = [
  { key: "1280-dark", width: 1280, colorScheme: "dark" },
  { key: "1280-light", width: 1280, colorScheme: "light" },
  { key: "390-dark", width: 390, colorScheme: "dark" },
  { key: "390-light", width: 390, colorScheme: "light" },
];

const facts = {};

const browser = await chromium.launch();
for (const c of cases) {
  const cropH = c.width === 1280 ? 1841 : 2479;
  const context = await browser.newContext({
    viewport: { width: c.width, height: cropH },
    colorScheme: c.colorScheme,
    reducedMotion: "reduce",
    storageState: undefined,
  });
  await context.clearCookies();
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await page.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 120_000 });
  await page.evaluate(() => {
    localStorage.removeItem("theme");
    sessionStorage.clear();
  });
  const measured = await page.evaluate(() => {
    const html = document.documentElement;
    const body = document.body;
    const lib = document.getElementById("library");
    const h1 = document.getElementById("hero-heading");
    const h1Size = h1 ? getComputedStyle(h1).fontSize : null;
    const bodyBg = getComputedStyle(body).backgroundColor;
    const libBg = lib ? getComputedStyle(lib).backgroundColor : null;
    const btn = document.querySelector(".home-hero-btn-primary");
    const primaryBtnBg = btn ? getComputedStyle(btn).backgroundColor : null;
    return {
      htmlClass: html.className,
      bodyBg,
      libBg,
      h1Size,
      primaryBtnBg,
      docH: document.documentElement.scrollHeight,
      libH: lib ? lib.offsetHeight : null,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  facts[c.key] = { ...measured, consoleErrors };
  await page.screenshot({
    path: join(OUT_DIR, `live-${c.key}.png`),
    clip: {
      x: 0,
      y: 0,
      width: c.width,
      height: Math.min(cropH, measured.docH),
    },
  });
  await context.close();
}
await browser.close();

const slim = Object.fromEntries(
  Object.entries(facts).map(([k, v]) => {
    const { consoleErrors: _e, ...rest } = v;
    return [k, rest];
  }),
);
writeFileSync(join(OUT_DIR, "live-facts.json"), `${JSON.stringify(slim, null, 2)}\n`);
const errSummary = Object.entries(facts).map(
  ([k, v]) => `${k}: ${v.consoleErrors.length} console error(s)`,
);
console.log(errSummary.join("\n"));
console.log(JSON.stringify(slim, null, 2));