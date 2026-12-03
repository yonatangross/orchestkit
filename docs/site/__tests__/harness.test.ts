// The one harness pick: its order of choice, the source it reports
// (install_viewed.source), blocked storage and the URL it writes.

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	HARNESS_STORAGE_KEY,
	harnessUrl,
	pickHarness,
	resetHarness,
	syncHarness,
	useHarness,
} from "@/lib/harness";

beforeEach(() => resetHarness());

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.restoreAllMocks();
});

/** The pick as a component sees it, after applying a query string. */
function synced(search: string) {
	const hook = renderHook(() => useHarness());
	act(() => syncHarness(search));
	return hook;
}

describe("harness pick", () => {
	it("is Claude Code on a first visit", () => {
		expect(synced("").result.current).toEqual({ id: "claude", source: "default" });
	});

	it("takes the stored pick, and says it is stored", () => {
		localStorage.setItem(HARNESS_STORAGE_KEY, "muse");
		expect(synced("").result.current).toEqual({ id: "muse", source: "stored" });
	});

	it("takes ?host= over the stored pick, and does not store it", () => {
		localStorage.setItem(HARNESS_STORAGE_KEY, "muse");
		expect(synced("?host=Pi").result.current).toEqual({ id: "pi", source: "deeplink" });
		expect(localStorage.getItem(HARNESS_STORAGE_KEY)).toBe("muse");
	});

	it("ignores an unknown host and an unknown stored value", () => {
		localStorage.setItem(HARNESS_STORAGE_KEY, "windsurf");
		expect(synced("?host=nope").result.current).toEqual({ id: "claude", source: "default" });
	});

	it("keeps source=click when the click's own URL comes back", () => {
		const hook = synced("");
		act(() => pickHarness("cursor"));
		act(() => syncHarness("?host=cursor"));
		expect(hook.result.current).toEqual({ id: "cursor", source: "click" });
		// A later link to another host is a deep link again.
		act(() => syncHarness("?host=devin"));
		expect(hook.result.current).toEqual({ id: "devin", source: "deeplink" });
	});

	it("works for this page when storage is blocked", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		const hook = synced("");
		act(() => pickHarness("codex"));
		expect(hook.result.current).toEqual({ id: "codex", source: "click" });
		// The URL carries it from here.
		act(() => syncHarness("?host=codex"));
		expect(hook.result.current.id).toBe("codex");
	});

	it("gives a component that mounts later the current pick", () => {
		act(() => pickHarness("agy"));
		expect(renderHook(() => useHarness()).result.current.id).toBe("agy");
	});

	it("writes ?host= for every harness but the default, keeping the rest", () => {
		const base = "https://orchestkit.dev/?view=agents&host=pi#take";
		expect(harnessUrl(base, "devin")).toBe("/?view=agents&host=devin#take");
		expect(harnessUrl(base, "claude")).toBe("/?view=agents#take");
	});
});
