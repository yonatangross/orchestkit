// install_copied must travel the whole chain: track() -> first-party beacon ->
// mirrorToPostHog -> capturePostHog, with its host and surface props and its
// own name. PostHog showed zero install_copied in 30 days (2026-12-09); the
// production chunk and the autocapture control showed the handler is wired and
// no consented visitor copied an install chip, so this pins the chain rather than
// changing it. The consent gate itself (a no-op until "accepted") lives in
// lib/posthog-loader.ts and is covered by __tests__/posthog-consent.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const capturePostHog = vi.fn();
vi.mock("@/lib/posthog-loader", () => ({
	capturePostHog: (name: string, props?: Record<string, unknown>) => capturePostHog(name, props),
}));

import { track } from "@/lib/search-beacon";

describe("install_copied reaches the PostHog mirror", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		capturePostHog.mockReset();
		Object.defineProperty(navigator, "sendBeacon", {
			value: vi.fn(() => true),
			configurable: true,
			writable: true,
		});
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("sends the name unchanged with host and surface", () => {
		track("install_copied", { host: "claude", surface: "hero" });
		expect(capturePostHog).toHaveBeenCalledTimes(1);
		const [name, props] = capturePostHog.mock.calls[0];
		expect(name).toBe("install_copied");
		expect(props).toMatchObject({ host: "claude", surface: "hero" });
	});

	it("setup_copied takes the same path, so a setup copy is never counted as an install", () => {
		track("setup_copied", { host: "cursor", surface: "docs-card" });
		expect(capturePostHog.mock.calls.map(([name]) => name)).toEqual(["setup_copied"]);
	});

	it("sends nothing in development (negative control: the chain is not always open)", () => {
		vi.stubEnv("NODE_ENV", "development");
		track("install_copied", { host: "claude", surface: "hero" });
		expect(capturePostHog).not.toHaveBeenCalled();
	});
});
