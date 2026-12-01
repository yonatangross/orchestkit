// The pixel dissolve between the two home page views: the swap runs exactly
// once, the canvas is removed, and reduced motion skips it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dissolve } from "@/lib/audience-dissolve";

let frames: FrameRequestCallback[] = [];
let reduced = false;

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
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
	vi.stubGlobal("cancelAnimationFrame", () => {
		frames = [];
	});
	vi.spyOn(window, "matchMedia").mockImplementation(
		(query) => ({ matches: reduced && query.includes("reduce") }) as MediaQueryList,
	);
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
		clearRect: () => {},
		fillRect: () => {},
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
		dissolve(swap);
		expect(canvases()).toHaveLength(1);
		expect(canvases()[0].getAttribute("aria-hidden")).toBe("true");
		frame(1000);
		expect(swap).not.toHaveBeenCalled();
		frame(1320);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(1);
		frame(1800);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(0);
	});

	it("swaps at once with no canvas under reduced motion", () => {
		reduced = true;
		const swap = vi.fn();
		dissolve(swap);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(0);
	});

	it("still swaps when no frame runs (hidden tab)", () => {
		const swap = vi.fn();
		dissolve(swap);
		vi.advanceTimersByTime(1240);
		expect(swap).toHaveBeenCalledTimes(1);
		expect(canvases()).toHaveLength(0);
	});

	it("ends the earlier run when a second switch starts", () => {
		const first = vi.fn();
		const second = vi.fn();
		dissolve(first);
		dissolve(second);
		expect(first).toHaveBeenCalledTimes(1);
		expect(second).not.toHaveBeenCalled();
		expect(canvases()).toHaveLength(1);
	});
});
