// The pixel curtain between the two home page views (approved design, round 3,
// 2026-12-01). It follows the reading direction: going to agents it enters at
// the inline start and leaves at the inline end (left to right in English, right
// to left in Hebrew); coming back it runs the other way. A throwaway canvas
// under the header; the panels swap at its middle, when it covers the page.
// Skipped under reduced motion and where there is no 2d canvas.

import type { Audience } from "@/lib/audience";

export type ReadingDirection = "ltr" | "rtl";

const DURATION_MS = 760;
const CELL = 22;
/** The curtain's body, and the colours of its two moving edges. */
const GROUND_TOKEN = "--card";
const EDGE_TOKENS = ["--foreground", "--ink-gold", "--primary", "--ink-george-ice"];

/** Which side the curtain enters from. */
export function entersFromRight(dir: ReadingDirection, to: Audience): boolean {
	return (dir === "rtl") === (to === "agents");
}

let stop: (() => void) | null = null;

export function dissolve(
	swap: () => void,
	{ dir, to }: { dir: ReadingDirection; to: Audience },
): void {
	stop?.();
	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		swap();
		return;
	}
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d");
	if (!context) {
		swap();
		return;
	}
	const top = Math.max(0, document.getElementById("nd-nav")?.getBoundingClientRect().bottom ?? 0);
	const width = window.innerWidth;
	const height = Math.max(1, window.innerHeight - top);
	const fromRight = entersFromRight(dir, to);
	canvas.width = width;
	canvas.height = height;
	canvas.className = "ork-dissolve";
	canvas.dataset.from = fromRight ? "right" : "left";
	canvas.setAttribute("aria-hidden", "true");
	canvas.style.top = `${top}px`;
	canvas.style.height = `${height}px`;
	document.body.appendChild(canvas);

	const styles = getComputedStyle(document.documentElement);
	const token = (name: string) => styles.getPropertyValue(name).trim();
	const ground = token(GROUND_TOKEN);
	const edges = EDGE_TOKENS.map(token);
	// A cell fills when the front reaches it and empties when the back does; the
	// small per-cell jitter breaks the front into pixels.
	const cells: { x: number; y: number; enter: number; leave: number; edge: string }[] = [];
	const columns = Math.ceil(width / CELL);
	for (let y = 0; y < Math.ceil(height / CELL); y++) {
		for (let x = 0; x < columns; x++) {
			const along = ((fromRight ? columns - 1 - x : x) + 0.5) / columns;
			const at = along * 0.82 + (((x * 37 + y * 91) % 23) / 23) * 0.18;
			cells.push({
				x,
				y,
				enter: at * 0.42,
				leave: 0.52 + at * 0.42,
				edge: edges[(x * 7 + y * 13) % edges.length],
			});
		}
	}

	let frame = 0;
	let start: number | undefined;
	let swapped = false;
	const swapOnce = () => {
		if (swapped) return;
		swapped = true;
		swap();
	};
	const finish = () => {
		cancelAnimationFrame(frame);
		clearTimeout(fallback);
		canvas.remove();
		stop = null;
		swapOnce();
	};
	// Frames do not run in a hidden tab; the swap must still happen.
	const fallback = setTimeout(finish, DURATION_MS * 2);
	stop = finish;

	const step = (now: number) => {
		start ??= now;
		const progress = (now - start) / DURATION_MS;
		if (progress >= 0.5) swapOnce();
		context.clearRect(0, 0, width, height);
		for (const cell of cells) {
			if (progress < cell.enter || progress > cell.leave + 0.06) continue;
			const grown = Math.min(1, (progress - cell.enter) / 0.06);
			const gone = Math.max(0, (progress - cell.leave) / 0.06);
			// A full cell overlaps its neighbours a little, so no seam shows.
			const size = CELL * grown * (1 - gone) + (grown === 1 && gone === 0 ? 0.6 : 0);
			const onEdge = progress - cell.enter < 0.1 || progress > cell.leave - 0.04;
			context.fillStyle = onEdge ? cell.edge : ground;
			context.fillRect(cell.x * CELL + (CELL - size) / 2, cell.y * CELL + (CELL - size) / 2, size, size);
		}
		if (progress < 1.04) frame = requestAnimationFrame(step);
		else finish();
	};
	frame = requestAnimationFrame(step);
}
