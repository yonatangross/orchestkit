// The pixel curtain between the two home page views: it follows the reading
// direction, the swap runs exactly once, the canvas is removed, and reduced
// motion skips it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dissolve, entersFromRight } from "@/lib/audience-dissolve";

let frames: FrameRequestCallback[] = [];
let reduced = false;
/** x of every cell drawn since the last reset. */
let drawn: number[] = [];
const toAgents = { dir: "ltr", to: "agents" } as const;

const canvases = () => document.querySelectorAll("canvas.ork-dissolve");
/** Run the queued animation frame at `time` milliseconds. */
const frame = (time: number) => {
	const queued = frames;
	frames = [];
	for (const callback of queued) callback(time);
};

beforeEach(() => {
	vi.useFakeTimers();
	frames = [];
	reduced = false;
	drawn = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
	vi.stubGlobal("cancelAnimationFrame", () => {
		frames = [];
	});
	vi.spyOn(window, "matchMedia").mockImplementation(
		(query) => ({ matches: reduced && query.includes("reduce") }) as MediaQueryList,
	);
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
		clearRect: () => {},
		fillRect: (x: number) => drawn.push(x),
	} as unknown as ReturnType<HTMLCanvasElement["getContext"]>);
});

afterEach(() => {
	// Ends any run still open, so its timer cannot reach the next test.
	vi.runAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("dissolve", () => {
	it("swaps at the middle, once, then removes its canvas", () => {
		const swap = vi.fn();
		dissolve(swap, toAgents);
		expect(canvases()).toHaveLength(1);
		expect(canvases()[0].getAttribute("aria-hidden")).toBe("true");
		frame(1000);
		expect(swap).not.toHaveBeenCalled();
		frame(1390);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(1);
		frame(1800);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(0);
	});

	it("swaps at once with no canvas under reduced motion", () => {
		reduced = true;
		const swap = vi.fn();
		dissolve(swap, toAgents);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(0);
	});

	it("still swaps when no frame runs (hidden tab)", () => {
		const swap = vi.fn();
		dissolve(swap, toAgents);
		vi.advanceTimersByTime(1520);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(0);
	});

	it("ends the earlier run when a second switch starts", () => {
		const first = vi.fn();
		const second = vi.fn();
		dissolve(first, toAgents);
		dissolve(second, toAgents);
		expect(first).toHaveBeenCalledTimes(1);
		expect(second).not.toHaveBeenCalled();
		expect(canvases()).toHaveLength(1);
	});

	it.each([
		["ltr", "agents", "left"],
		["ltr", "humans", "right"],
		["rtl", "agents", "right"],
		["rtl", "humans", "left"],
	] as const)("reading %s, going to %s, the curtain enters from the %s", (dir, to, side) => {
		expect(entersFromRight(dir, to)).toBe(side === "right");
		dissolve(vi.fn(), { dir, to });
		expect((canvases()[0] as HTMLCanvasElement).dataset.from).toBe(side);
		// Early in the run, only the cells on the entry side are filled.
		frame(1000);
		frame(1000 + 760 * 0.12);
		expect(drawn.length).toBeGreaterThan(0);
		const middle = drawn.reduce((sum, x) => sum + x, 0) / drawn.length;
		if (side === "left") expect(middle).toBeLessThan(window.innerWidth / 2);
		else expect(middle).toBeGreaterThan(window.innerWidth / 2);
	});

	it("covers the whole page at the middle, when the views swap", () => {
		dissolve(vi.fn(), toAgents);
		frame(1000);
		drawn = [];
		frame(1000 + 760 * 0.5);
		const cells = Math.ceil(window.innerWidth / 22) * Math.ceil(window.innerHeight / 22);
		expect(drawn).toHaveLength(cells);
	});
});
