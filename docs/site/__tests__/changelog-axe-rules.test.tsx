import axe from "axe-core";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReleaseNotesView } from "@/components/changelog-release-notes";
import { ReleaseTimelineStrip } from "@/components/changelog-timeline-strip";
import { CHANGELOG_ENTRIES } from "@/lib/generated/changelog-data";

// The two axe rules the e2e a11y gate (e2e/a11y.spec.ts) failed /changelog on.
// dlitem: dt/dd outside a real dl (the Breaking call-out was a dl with
// role="note" and an h4 child); it is structural, so axe runs it here.
// label-content-name-mismatch (the timeline strip links carried an aria-label
// that did not contain the visible text) needs layout, which happy-dom does not
// have, so that one is asserted as its invariant: no aria-label that drops
// visible text. The browser gate stays the authority for both.
const RULES = ["dlitem"];

async function violations(root: Element) {
	const res = await axe.run(root, { runOnly: { type: "rule", values: RULES } });
	return res.violations.map((v) => v.id).sort();
}

describe("changelog structural axe rules", () => {
	it("control: the old Breaking markup is flagged", async () => {
		const { container } = render(
			<div>
				<dl role="note">
					<h4>Breaking</h4>
					<dt>What</dt>
					<dd>x</dd>
				</dl>
			</div>,
		);
		expect(await violations(container)).toEqual(RULES.slice().sort());
	});

	it("the 11.0.0 release block (Breaking call-out) has neither violation", async () => {
		const entry = CHANGELOG_ENTRIES.find((e) => e.version === "11.0.0");
		if (!entry) throw new Error("no 11.0.0 entry");
		const { container } = render(<ReleaseNotesView entry={entry} />);
		expect(container.querySelector("[data-changelog-breaking] dl dt")).not.toBeNull();
		expect(await violations(container)).toEqual([]);
	});

	it("the timeline strip links take their name from visible text (no aria-label that drops it)", () => {
		const { container } = render(<ReleaseTimelineStrip entries={CHANGELOG_ENTRIES.slice(0, 3)} upcoming="11.0.2" />);
		const links = [...container.querySelectorAll("a")];
		expect(links.length).toBe(3);
		for (const a of links) {
			const label = a.getAttribute("aria-label");
			const visible = [...a.childNodes]
				.filter((n) => !(n instanceof Element && n.classList.contains("sr-only")))
				.map((n) => n.textContent ?? "")
				.join(" ");
			if (label) expect(label.replace(/\s+/g, " ")).toContain(visible.replace(/\s+/g, " ").trim());
			expect(a.textContent).toMatch(/\d+\.\d+\.\d+/);
		}
	});
});
