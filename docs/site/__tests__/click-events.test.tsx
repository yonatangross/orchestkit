// Named click events for the funnel, sent through capturePostHog (a no-op
// until the visitor allows analytics, covered by posthog-consent.test.ts).

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/posthog-loader", () => ({ capturePostHog: vi.fn() }));
vi.mock("@/lib/search-beacon", () => ({ track: vi.fn() }));
vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn().mockResolvedValue(true) }));
vi.mock("next/navigation", () => ({
	usePathname: () => "/",
	useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
	useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
	default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}));

import { capturePostHog } from "@/lib/posthog-loader";
import { GetStartedLink } from "@/components/get-started-link";
import { TakeItWidget } from "@/components/audience/take-it-widget";
import { AudienceToggle } from "@/components/audience/audience-toggle";

const capture = vi.mocked(capturePostHog);

beforeEach(() => capture.mockClear());

describe("Get started", () => {
	it("reports get_started_clicked with its location", () => {
		render(
			<GetStartedLink href="/docs/getting-started/first-10-minutes" location="hero">
				Get started
			</GetStartedLink>,
		);
		fireEvent.click(screen.getByRole("link", { name: "Get started" }));
		expect(capture).toHaveBeenCalledWith("get_started_clicked", { location: "hero" });
	});
});

describe("Take it to your agent", () => {
	it("reports the open link and the copy button under different names", () => {
		render(<TakeItWidget />);
		const open = screen.getAllByRole("link", { name: /^Open in |: /i })[0];
		fireEvent.click(open);
		expect(capture).toHaveBeenCalledWith("open_in_agent_clicked", {
			skill: expect.any(String),
			agent: expect.any(String),
		});

		capture.mockClear();
		fireEvent.click(screen.getAllByRole("button", { name: /^Copy for |^Copied|: /i })[0]);
		expect(capture).toHaveBeenCalledWith("copy_prompt_clicked", {
			skill: expect.any(String),
			agent: expect.any(String),
		});
	});
});

describe("Humans or Agents toggle", () => {
	it("reports audience_toggled with the chosen view", () => {
		render(<AudienceToggle />);
		fireEvent.click(screen.getByLabelText("Agents"));
		expect(capture).toHaveBeenCalledWith("audience_toggled", { view: "agents" });
	});
});
