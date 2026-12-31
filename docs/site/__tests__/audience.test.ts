// Which view of the home page shows: ?view=, then the stored choice, then
// humans. The inline pre-paint script repeats the rule, so both are run here
// on the same inputs.

import { afterEach, describe, expect, it } from "vitest";
import {
	AUDIENCE_ATTR,
	AUDIENCE_PARAM,
	AUDIENCE_PICK_ATTR,
	AUDIENCE_SCRIPT,
	AUDIENCE_STORAGE_KEY,
	audienceUrl,
	resolveAudience,
} from "@/lib/audience";

const CASES: [search: string, stored: string | null, view: string][] = [
	["", null, "humans"],
	["", "agents", "agents"],
	["", "humans", "humans"],
	["", "robots", "humans"],
	["?view=agents", null, "agents"],
	["?view=agents", "humans", "agents"],
	["?view=humans", "agents", "humans"],
	["?view=nonsense", "agents", "agents"],
	["?host=cursor", "agents", "agents"],
];

function runScript(path: string) {
	window.history.replaceState(null, "", path);
	new Function(AUDIENCE_SCRIPT)();
}

afterEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute(AUDIENCE_ATTR);
	document.documentElement.removeAttribute(AUDIENCE_PICK_ATTR);
	window.history.replaceState(null, "", "/");
});

describe("resolveAudience", () => {
	it.each(CASES)("search %j, stored %j gives %s", (search, stored, view) => {
		expect(resolveAudience(search, stored)).toBe(view);
	});
});

describe("AUDIENCE_SCRIPT (the pre-paint copy of the rule)", () => {
	it("names the same storage key, parameter and attributes as the module", () => {
		for (const name of [AUDIENCE_STORAGE_KEY, AUDIENCE_PARAM, AUDIENCE_ATTR, AUDIENCE_PICK_ATTR]) {
			expect(AUDIENCE_SCRIPT).toContain(`"${name}"`);
		}
	});

	it.each(CASES)("search %j, stored %j sets %s on <html>", (search, stored, view) => {
		if (stored) localStorage.setItem(AUDIENCE_STORAGE_KEY, stored);
		runScript(`/${search}`);
		expect(document.documentElement.getAttribute(AUDIENCE_ATTR)).toBe(view);
		expect(document.documentElement.getAttribute(AUDIENCE_PICK_ATTR)).toBe(view);
	});

	it("does nothing away from the home page", () => {
		localStorage.setItem(AUDIENCE_STORAGE_KEY, "agents");
		runScript("/about?view=agents");
		expect(document.documentElement.hasAttribute(AUDIENCE_ATTR)).toBe(false);
	});

	it("only reads storage, never writes it", () => {
		runScript("/?view=agents");
		expect(localStorage.getItem(AUDIENCE_STORAGE_KEY)).toBeNull();
	});

	it("is safe to inline in a script tag", () => {
		expect(AUDIENCE_SCRIPT).not.toContain("</");
	});
});

describe("audienceUrl", () => {
	it("adds ?view=agents and keeps other parameters and the hash", () => {
		expect(audienceUrl("https://orchestkit.dev/?host=cursor#faq", "agents")).toBe(
			"/?host=cursor&view=agents#faq",
		);
	});

	it("removes the parameter on the humans view", () => {
		expect(audienceUrl("https://orchestkit.dev/?view=agents", "humans")).toBe("/");
		expect(audienceUrl("https://orchestkit.dev/?view=agents&lib=agents", "humans")).toBe("/?lib=agents");
	});
});
