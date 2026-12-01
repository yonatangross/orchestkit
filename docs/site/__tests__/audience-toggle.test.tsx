import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudienceToggle } from "@/components/audience/audience-toggle";
import { AUDIENCE_ATTR, AUDIENCE_PICK_ATTR, AUDIENCE_STORAGE_KEY } from "@/lib/audience";

const nav = vi.hoisted(() => ({ pathname: "/", query: "" }));
const track = vi.hoisted(() => vi.fn());
const dissolve = vi.hoisted(() => vi.fn((swap: () => void) => swap()));
vi.mock("@/lib/audience-dissolve", () => ({ dissolve }));

vi.mock("next/navigation", () => ({
	usePathname: () => nav.pathname,
	useSearchParams: () => new URLSearchParams(nav.query),
}));
vi.mock("@/lib/search-beacon", () => ({ track }));

const html = () => document.documentElement;
const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;
// The observer behind the radios' checked state reports in a microtask.
const flush = () => act(async () => {});

beforeEach(() => {
	nav.pathname = "/";
	nav.query = "";
	window.history.replaceState(null, "", "/");
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	html().removeAttribute(AUDIENCE_ATTR);
	html().removeAttribute(AUDIENCE_PICK_ATTR);
	track.mockClear();
	dissolve.mockClear();
});

describe("AudienceToggle", () => {
	it("is a named radiogroup of two radios, humans picked on a first visit", async () => {
		render(<AudienceToggle />);
		await flush();
		expect(screen.getByRole("radiogroup", { name: "Who is reading this page" })).toBeTruthy();
		expect(screen.getAllByRole("radio")).toHaveLength(2);
		expect(radio(/Humans/).checked).toBe(true);
		expect(radio(/Agents/).checked).toBe(false);
		// One name, so arrow keys move between the two natively.
		expect(radio(/Humans/).name).toBe(radio(/Agents/).name);
		expect(html().getAttribute(AUDIENCE_ATTR)).toBe("humans");
	});

	it("passes its reading direction to the curtain, left to right by default", async () => {
		render(<AudienceToggle />);
		await flush();
		expect(screen.getByRole("radiogroup").getAttribute("dir")).toBe("ltr");
		fireEvent.click(radio(/Agents/));
		expect(dissolve).toHaveBeenLastCalledWith(expect.any(Function), { dir: "ltr", to: "agents" });
	});

	it("mirrors and sends the curtain the other way for a right-to-left site", async () => {
		render(<AudienceToggle dir="rtl" />);
		await flush();
		expect(screen.getByRole("radiogroup").getAttribute("dir")).toBe("rtl");
		fireEvent.click(radio(/Agents/));
		await flush();
		fireEvent.click(radio(/Humans/));
		expect(dissolve.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
			{ dir: "rtl", to: "agents" },
			{ dir: "rtl", to: "humans" },
		]);
	});

	it("renders nothing away from the home page", () => {
		nav.pathname = "/about";
		const { container } = render(<AudienceToggle />);
		expect(container.innerHTML).toBe("");
	});

	it("switches the view, remembers it, writes ?view=agents and tracks once", async () => {
		render(<AudienceToggle />);
		await flush();
		fireEvent.click(radio(/Agents/));
		await flush();
		expect(radio(/Agents/).checked).toBe(true);
		expect(html().getAttribute(AUDIENCE_PICK_ATTR)).toBe("agents");
		// The curtain is stubbed to swap at once; its own test covers it.
		expect(html().getAttribute(AUDIENCE_ATTR)).toBe("agents");
		expect(localStorage.getItem(AUDIENCE_STORAGE_KEY)).toBe("agents");
		expect(window.location.search).toBe("?view=agents");
		expect(track.mock.calls).toEqual([
			["agent_view_toggled", { site: "orchestkit", view: "agents", source: "toggle" }],
		]);

		fireEvent.click(radio(/Humans/));
		await flush();
		expect(html().getAttribute(AUDIENCE_ATTR)).toBe("humans");
		expect(localStorage.getItem(AUDIENCE_STORAGE_KEY)).toBe("humans");
		expect(window.location.search).toBe("");
		expect(track).toHaveBeenCalledTimes(2);
	});

	it("applies the stored choice on mount without tracking or rewriting the URL", async () => {
		localStorage.setItem(AUDIENCE_STORAGE_KEY, "agents");
		render(<AudienceToggle />);
		await flush();
		expect(radio(/Agents/).checked).toBe(true);
		expect(html().getAttribute(AUDIENCE_ATTR)).toBe("agents");
		expect(window.location.search).toBe("");
		expect(track).not.toHaveBeenCalled();
	});

	it("lets ?view= in the URL win over the stored choice, without storing it", async () => {
		localStorage.setItem(AUDIENCE_STORAGE_KEY, "agents");
		window.history.replaceState(null, "", "/?view=humans");
		render(<AudienceToggle />);
		await flush();
		expect(radio(/Humans/).checked).toBe(true);
		expect(localStorage.getItem(AUDIENCE_STORAGE_KEY)).toBe("agents");
	});

	it("keeps the view when another parameter changes the query", async () => {
		window.history.replaceState(null, "", "/?view=humans");
		localStorage.setItem(AUDIENCE_STORAGE_KEY, "agents");
		const { rerender } = render(<AudienceToggle />);
		await flush();
		// The host picker rewrites the query and drops ?view=.
		nav.query = "host=cursor";
		rerender(<AudienceToggle />);
		await flush();
		expect(html().getAttribute(AUDIENCE_ATTR)).toBe("humans");
	});

	it("follows a later in-app link to ?view=agents", async () => {
		const { rerender } = render(<AudienceToggle />);
		await flush();
		nav.query = "view=agents";
		rerender(<AudienceToggle />);
		await flush();
		expect(html().getAttribute(AUDIENCE_ATTR)).toBe("agents");
		expect(radio(/Agents/).checked).toBe(true);
		expect(track).not.toHaveBeenCalled();
	});
});
