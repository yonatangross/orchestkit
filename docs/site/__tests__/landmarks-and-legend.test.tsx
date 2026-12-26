import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { HomeContainer } from "../app/(home)/home-container";

describe("home layout container", () => {
	it("is not a second <main>: pages under (home) and the 404 render their own", () => {
		const { container } = render(
			<HomeContainer className="extra">
				<main>page</main>
			</HomeContainer>,
		);
		expect(container.querySelectorAll("main")).toHaveLength(1);
		const shell = container.querySelector("#nd-home-layout");
		expect(shell?.tagName).toBe("DIV");
		expect(shell?.className).toContain("extra");
	});
});
