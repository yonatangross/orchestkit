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
import { DocsTable } from "@/components/hook-event-table";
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

	it("still lets the hook index table detect a header row built from ColumnHeader", () => {
		const { container } = render(
			<DocsTable>
				<thead>
					<tr>
						<ColumnHeader>Category</ColumnHeader>
						<ColumnHeader>Hooks</ColumnHeader>
						<ColumnHeader>Description</ColumnHeader>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td>
							<a href="/docs/reference/hooks/x">Pretool</a>
						</td>
						<td>3</td>
						<td>Runs before tools</td>
					</tr>
				</tbody>
			</DocsTable>,
		);
		// Parsed as an index list, not left as a raw table.
		expect(container.querySelector("table")).toBeNull();
		expect(container.querySelector("a[href='/docs/reference/hooks/x']")).not.toBeNull();
	});
});

describe("hook index list", () => {
	it("holds only listitems, and no listitem sits inside a link", () => {
		const { container } = render(
			<DocsTable>
				<thead>
					<tr>
						<th>Category</th>
						<th>Hooks</th>
						<th>Description</th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td>
							<a href="/docs/reference/hooks/a">A</a>
						</td>
						<td>1</td>
						<td>First</td>
					</tr>
					<tr>
						<td>
							<a href="/docs/reference/hooks/b">B</a>
						</td>
						<td>2</td>
						<td>Second</td>
					</tr>
				</tbody>
			</DocsTable>,
		);
		const list = container.querySelector("[role=list]");
		expect(list).not.toBeNull();
		const children = [...(list as Element).children];
		expect(children.map((c) => c.getAttribute("role"))).toEqual(["listitem", "listitem"]);
		expect(container.querySelectorAll("a [role=listitem]")).toHaveLength(0);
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
