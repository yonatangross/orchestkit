import axe from "axe-core";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChangelogRail } from "@/components/changelog-rail";
import { releasePage } from "@/lib/changelog-archive";

const RULES = ["dlitem", "aria-required-children", "aria-required-parent", "button-name", "link-name"];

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
		expect(await violations(container)).toEqual(["dlitem"]);
	});

	it("checks the rendered release feed and its visible link names", async () => {
		const initial = releasePage(new URLSearchParams({ version: "12.4.0" }));
		const { container } = render(<ChangelogRail initial={initial} />);
		expect(container.querySelectorAll('[role="feed"] > article')).toHaveLength(9);
		expect(container.querySelector("table")).not.toBeNull();
		expect(await violations(container)).toEqual([]);
		for (const link of container.querySelectorAll("article a")) {
			const label = link.getAttribute("aria-label");
			if (label) expect(label).toContain(link.textContent?.trim());
		}
	});
});
