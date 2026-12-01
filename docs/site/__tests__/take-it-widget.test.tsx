import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentIconProps } from "@/components/audience/agent-icon";
import { TAKE_AGENT_STORAGE_KEY, TakeItWidget } from "@/components/audience/take-it-widget";
import { TAKE_AGENTS, TAKE_SKILLS, takeLink, takePrompt } from "@/lib/agent-take";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/search-beacon", () => ({ track }));

const writeText = vi.fn(() => Promise.resolve());

beforeEach(() => {
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	track.mockClear();
	writeText.mockClear();
});

const flush = () => act(async () => {});
const links = (container: HTMLElement) => [...container.querySelectorAll<HTMLAnchorElement>("a")];

describe("take it to your agent: data", () => {
	it("links only the three agents whose vendor documents the format, under the app that opens", () => {
		expect(TAKE_AGENTS.filter((a) => a.link).map((a) => [a.id, a.name, a.link])).toEqual([
			["claude", "Claude Code", "claude-cli://open?q="],
			["chatgpt", "Codex", "codex://new?prompt="],
			["cursor", "Cursor", "cursor://anysphere.cursor-deeplink/prompt?text="],
		]);
	});

	it("carries the whole prompt in the link, encoded, under Claude Code's 5,000 characters", () => {
		for (const agent of TAKE_AGENTS.filter((a) => a.link)) {
			for (const skill of TAKE_SKILLS) {
				const href = takeLink(agent, skill.id)!;
				expect(decodeURIComponent(href.slice(agent.link!.length))).toBe(takePrompt(skill.id));
				expect(href.length).toBeLessThan(5000);
			}
		}
	});

	it("offers only skills that exist in this repository", () => {
		for (const skill of TAKE_SKILLS) {
			const path = resolve(__dirname, "../../../src/skills", skill.id, "SKILL.md");
			expect(existsSync(path), path).toBe(true);
		}
	});

	it("asks the agent to read and explain, and to wait for a yes", () => {
		const prompt = takePrompt("review-pr");
		expect(prompt).toContain("/raw/main/src/skills/review-pr/SKILL.md");
		expect(prompt).toContain("Do not install or run anything before I confirm.");
	});
});

describe("TakeItWidget", () => {
	it("shows one lead card and a list of the other five", () => {
		render(<TakeItWidget />);
		expect(screen.getByRole("heading", { level: 2, name: "Take it to your agent" })).toBeTruthy();
		expect(screen.getByRole("article").textContent).toContain("review-pr");
		expect(screen.getAllByRole("listitem")).toHaveLength(5);
	});

	it("offers every agent as a radio, Claude picked", () => {
		render(<TakeItWidget />);
		const group = screen.getByRole("group", { name: "Your agent" });
		const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
		expect(radios.map((r) => r.value)).toEqual(TAKE_AGENTS.map((a) => a.id));
		expect(radios.filter((r) => r.checked).map((r) => r.value)).toEqual(["claude"]);
	});

	it("holds both the deep link and the copy button, so CSS can pick by device", () => {
		const { container } = render(<TakeItWidget />);
		expect(links(container)).toHaveLength(TAKE_SKILLS.length);
		expect(links(container).every((a) => a.href.startsWith("claude-cli://open?q="))).toBe(true);
		expect(container.querySelectorAll("button.ork-take-has-link")).toHaveLength(TAKE_SKILLS.length);
		expect(screen.getByRole("link", { name: "Open in Claude Code: verify" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy for Claude Code: verify" })).toBeTruthy();
	});

	it("copies the card's prompt and tracks a copy", async () => {
		render(<TakeItWidget />);
		fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code: verify" }));
		await flush();
		expect(writeText).toHaveBeenCalledWith(takePrompt("verify"));
		expect(track).toHaveBeenCalledWith("agent_card_copied", {
			site: "orchestkit",
			card: "verify",
			agent: "claude",
			action: "copy",
		});
		expect(screen.getByRole("status").textContent).toBe("Copied. Paste it into Claude Code");
		expect(screen.getByRole("button", { name: "Copied: verify" })).toBeTruthy();
	});

	it("copies on a deep link click too, and tracks it as a deeplink", async () => {
		render(<TakeItWidget />);
		const link = screen.getByRole("link", { name: "Open in Claude Code: cover" });
		link.addEventListener("click", (event) => event.preventDefault());
		fireEvent.click(link);
		await flush();
		expect(writeText).toHaveBeenCalledWith(takePrompt("cover"));
		expect(track).toHaveBeenCalledWith("agent_card_copied", {
			site: "orchestkit",
			card: "cover",
			agent: "claude",
			action: "deeplink",
		});
	});

	it("says so when the clipboard refuses", async () => {
		writeText.mockImplementationOnce(() => Promise.reject(new Error("denied")));
		render(<TakeItWidget />);
		fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code: commit" }));
		await flush();
		expect(screen.getByRole("status").textContent).toBe("Copy was blocked");
		expect(screen.queryByRole("button", { name: "Copied: commit" })).toBeNull();
	});

	it("drops every link for an agent without a documented one, and remembers the pick", () => {
		const { container } = render(<TakeItWidget />);
		fireEvent.click(screen.getByRole("radio", { name: "Gemini" }));
		expect(links(container)).toHaveLength(0);
		expect(screen.getByRole("article").textContent).toContain("Copy for Gemini");
		expect(screen.queryByRole("button", { name: "or copy the prompt" })).toBeNull();
		expect(localStorage.getItem(TAKE_AGENT_STORAGE_KEY)).toBe("gemini");
		// Picking an agent is not one of the two approved events.
		expect(track).not.toHaveBeenCalled();
	});

	it("starts from the stored pick", () => {
		localStorage.setItem(TAKE_AGENT_STORAGE_KEY, "cursor");
		const { container } = render(<TakeItWidget />);
		expect(links(container)[0].href.startsWith("cursor://")).toBe(true);
	});

	it("draws every harness icon through the one icon prop", () => {
		const seen = new Set<string>();
		function Probe({ agent, placement }: AgentIconProps) {
			seen.add(placement);
			return <i data-probe={agent.id} />;
		}
		const { container } = render(<TakeItWidget icon={Probe} />);
		expect([...seen].sort()).toEqual(["lead", "picker", "row"]);
		expect(container.querySelectorAll(".ork-mark")).toHaveLength(0);
		expect(container.querySelectorAll("[data-probe]").length).toBeGreaterThan(TAKE_AGENTS.length);
	});
});
