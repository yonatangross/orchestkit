// Guards the version signal on API responses: every /api/* route, /api/health
// included, answers with `API-Version: v1`, and cross-origin readers can see it.
// The /api-policy prose promises both.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const config = readFileSync(resolve(__dirname, "../next.config.mjs"), "utf8");

describe("API-Version response header", () => {
	it("sets API-Version: v1 on /api/:path*", () => {
		expect(config).toMatch(
			/source: "\/api\/:path\*",\s*headers: \[\{ key: "API-Version", value: "v1" \}\]/,
		);
	});

	it("exposes API-Version to browsers", () => {
		expect(config).toMatch(/"Access-Control-Expose-Headers",[\s\S]{0,900}?"API-Version",/);
	});
});
