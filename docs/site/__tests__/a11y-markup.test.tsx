import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("@/lib/search-beacon", () => ({ track: vi.fn() }));

vi.mock("next/link", () => ({
	default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}));

import { ColumnHeader } from "@/components/column-header";
import { TrackedCodeBlock } from "@/components/tracked-code-block";

afterEach(cleanup);

describe("ColumnHeader (MDX th)", () => {
	it("scopes a header cell to its column, and lets an explicit scope win", () => {
		const { container } = render(
			<table>
				<thead>
					<tr>
						<ColumnHeader>Name</ColumnHeader>
						<ColumnHeader scope="row">Row</ColumnHeader>
					</tr>
				</thead>
			</table>,
		);
		const cells = [...container.querySelectorAll("th")].map((th) => th.getAttribute("scope"));
		expect(cells).toEqual(["col", "row"]);
	});
});

describe("TrackedCodeBlock", () => {
	function names(html: React.ReactNode) {
		const { container } = render(html);
		return [...container.querySelectorAll("[role=region]")].map((r) => r.getAttribute("aria-label"));
	}

	// The unique names are computed on the server (lib/code-region-name.tsx,
	// covered by __tests__/code-region-names.test.tsx); this component only
	// renders the name it is given.
	it("makes the scroll viewport a region named by its regionName prop", () => {
		const out = names(
			<>
				<TrackedCodeBlock regionName="Code (bash): npm install">
					<code className="language-bash">{"npm install\nnpm test"}</code>
				</TrackedCodeBlock>
				<TrackedCodeBlock regionName="Code (bash): npm install (2)">
					<code className="language-bash">{"npm install\nnpm test"}</code>
				</TrackedCodeBlock>
			</>,
		);
		expect(out).toEqual(["Code (bash): npm install", "Code (bash): npm install (2)"]);
	});

	it("falls back to the generic name when no regionName is passed", () => {
		const out = names(
			<TrackedCodeBlock>
				<code>ls</code>
			</TrackedCodeBlock>,
		);
		expect(out).toEqual(["Code"]);
	});
});
