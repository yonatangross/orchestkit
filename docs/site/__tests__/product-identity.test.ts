import { expect, it } from "vitest";
import { organizationNode } from "@/components/structured-data";

it("names the product without claiming a registered legal name", () => {
	const organization = organizationNode();
	expect(organization.name).toBe("OrchestKit");
	expect(organization).not.toHaveProperty("legalName");
});
