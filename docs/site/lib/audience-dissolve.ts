// The short pixel dissolve between the two home page views (approved design,
// round 2). A throwaway canvas under the header; the panels swap at its middle.
// Skipped under reduced motion and where there is no 2d canvas.

const DURATION_MS = 620;
const CELL = 22;
const COLOR_TOKENS = ["--ink-gold", "--primary", "--primary", "--card", "--card", "--muted-foreground"];

let stop: (() => void) | null = null;

export function dissolve(swap: () => void): void {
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
	canvas.width = width;
	canvas.height = height;
	canvas.className = "ork-dissolve";
	canvas.setAttribute("aria-hidden", "true");
	canvas.style.top = `${top}px`;
	canvas.style.height = `${height}px`;
	document.body.appendChild(canvas);

	const styles = getComputedStyle(document.documentElement);
	const colors = COLOR_TOKENS.map((name) => styles.getPropertyValue(name).trim());
	const cells: { x: number; y: number; delay: number; color: string }[] = [];
	const columns = Math.ceil(width / CELL);
	for (let y = 0; y < Math.ceil(height / CELL); y++) {
		for (let x = 0; x < columns; x++) {
			cells.push({
				x,
				y,
				delay: (x / columns) * 0.55 + ((x * 37 + y * 91) % 23) / 100,
				color: colors[(x * 7 + y * 13) % colors.length],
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
			const strength = 1 - Math.abs(progress - 0.2 - cell.delay * 0.75) / 0.2;
			if (strength <= 0) continue;
			const size = CELL * Math.min(1, strength * 1.3);
			context.fillStyle = cell.color;
			context.fillRect(cell.x * CELL + (CELL - size) / 2, cell.y * CELL + (CELL - size) / 2, size, size);
		}
		if (progress < 1.2) frame = requestAnimationFrame(step);
		else finish();
	};
	frame = requestAnimationFrame(step);
}
