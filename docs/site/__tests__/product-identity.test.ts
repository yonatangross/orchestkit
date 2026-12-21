import { expect, it } from "vitest";
import { GET } from "@/app/api/well-known/agent-card/route";
import { organizationNode } from "@/components/structured-data";

it("names the product without claiming a registered legal name", () => {
	const organization = organizationNode();
	expect(organization.name).toBe("OrchestKit");
	expect(organization).not.toHaveProperty("legalName");
});

it("keeps the public agent card provider", async () => {
	const card = await GET().json();
	expect(card.provider.organization).toBe("OrchestKit");
});
