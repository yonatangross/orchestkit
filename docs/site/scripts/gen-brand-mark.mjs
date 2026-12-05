// Rasterizes the site mark. public/brand/conductor-mark.svg is the only source:
// run `node scripts/gen-brand-mark.mjs` from docs/site after editing it.
// Writes favicon.svg (a byte copy), favicon.ico (32), apple-touch-icon.png (180),
// icon-512.png and icon-512-light.png. Needs the Playwright Chromium.
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const svg = readFileSync("public/brand/conductor-mark.svg", "utf8");

const browser = await chromium.launch();

async function raster(size, scheme, { bleed = false } = {}) {
	const page = await browser.newPage({
		viewport: { width: size, height: size },
		colorScheme: scheme,
	});
	// iOS masks the touch icon itself and paints transparency black, so that
	// one file gets a square, full-bleed tile.
	const source = bleed ? svg.replace(' rx="14"', "") : svg;
	await page.setContent(
		`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${source}`,
	);
	const png = await page.screenshot({ omitBackground: true });
	await page.close();
	return png;
}

// ICO container with one PNG entry.
function ico(png, size) {
	const header = Buffer.alloc(22);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(1, 4);
	header.writeUInt8(size, 6);
	header.writeUInt8(size, 7);
	header.writeUInt16LE(1, 10);
	header.writeUInt16LE(32, 12);
	header.writeUInt32LE(png.length, 14);
	header.writeUInt32LE(22, 18);
	return Buffer.concat([header, png]);
}

writeFileSync("public/favicon.svg", svg);
writeFileSync("public/favicon.ico", ico(await raster(32, "dark"), 32));
writeFileSync("public/apple-touch-icon.png", await raster(180, "dark", { bleed: true }));
writeFileSync("public/icon-512.png", await raster(512, "dark"));
writeFileSync("public/icon-512-light.png", await raster(512, "light"));

await browser.close();
