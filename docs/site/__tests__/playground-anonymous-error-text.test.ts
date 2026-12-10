// The playground docs/fix--privacy-preexisting-leaks-main/anonymous-error-text.html runs a copy of the shipped
// the shipped anonymous report functions in the browser. This test fails when the copy in the page and the source diverge, and checks the
// copy's answers against the function the site ships: a page that shows what the function does must run the function.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { anonymousErrorType, anonymousMessageHash, anonymousStack } from "@/lib/analytics-consent-gate";

const SITE = path.resolve(__dirname, "..");
const PAGE = path.resolve(SITE, "../fix--privacy-preexisting-leaks-main/anonymous-error-text.html");
const PUBLIC_PAGE = path.resolve(SITE, "public/lab/anonymous-error-text.html");

async function embeddedCode(file: string): Promise<string> {
	const html = fs.readFileSync(file, "utf8");
	const match = html.match(/<script type="text\/plain" id="shipped">\n([\s\S]*?)<\/script>/);
	if (!match) throw new Error(`no embedded copy in ${file}`);
	return match[1];
}

async function expectedCode(): Promise<string> {
	const { transformSync } = await import("esbuild");
	const source = fs.readFileSync(path.join(SITE, "lib/analytics-consent-gate.ts"), "utf8");
	return transformSync(source, { loader: "ts", format: "esm", target: "es2022" }).code;
}

describe("the playground runs the shipped function", () => {
	it("the page's embedded copy is the source, transpiled", async () => {
		expect(await embeddedCode(PAGE)).toBe(await expectedCode());
	});

	it("the published Lab page is the same page", async () => {
		expect(await embeddedCode(PUBLIC_PAGE)).toBe(await expectedCode());
	});

	it("the embedded copy answers like the shipped function", async () => {
		const code = await embeddedCode(PAGE);
		const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
		for (const [name, message, stack] of [
			["TypeError", "failed for me@example.test", "TypeError: failed\n    at fn (https://orchestkit.dev/_next/static/chunks/app-1a2b.js?v=SECRET:12:5)"],
			["Load /docs?q=x", "https://demo:sample@example.test/a?q=x", "fn@https://orchestkit.dev/a/b.js:7:9"],
			["", "", ""],
		]) {
			expect(mod.anonymousErrorType(name)).toBe(anonymousErrorType(name));
			expect(mod.anonymousMessageHash(message)).toBe(anonymousMessageHash(message));
			expect(mod.anonymousStack(stack)).toBe(anonymousStack(stack));
		}
	});
});
