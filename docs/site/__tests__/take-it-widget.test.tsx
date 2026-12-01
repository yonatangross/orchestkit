import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_MARKS, HARNESS_MARKS } from "@/components/audience/agent-mark-data";
import { TakeItWidget } from "@/components/audience/take-it-widget";
import { CODEX_PACK_SKILLS, TAKE_AGENTS, TAKE_SKILLS, takeLink, takePrompt } from "@/lib/agent-take";
import { HARNESS_STORAGE_KEY, resetHarness } from "@/lib/harness";
import { HOST_IDS, HOST_INSTALL_BY_ID } from "@/lib/host-installs";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/search-beacon", () => ({ track }));

const writeText = vi.fn(() => Promise.resolve());

beforeEach(() => {
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	resetHarness();
	window.history.replaceState(null, "", "/");
	track.mockClear();
	writeText.mockClear();
});

const flush = () => act(async () => {});
const links = (container: HTMLElement) => [...container.querySelectorAll<HTMLAnchorElement>("a")];

describe("take it to your agent: data", () => {
	it("offers the hosts of the Install for row, in its order", () => {
		expect(TAKE_AGENTS.map((a) => a.id)).toEqual(HOST_IDS);
	});

	it("links only the three agents whose vendor documents the format", () => {
		expect(TAKE_AGENTS.filter((a) => a.link).map((a) => [a.id, a.link])).toEqual([
			["claude", "claude-cli://open?q="],
			["cursor", "cursor://anysphere.cursor-deeplink/prompt?text="],
			["codex", "codex://new?prompt="],
		]);
	});

	it("carries the whole prompt in the link, encoded, under Claude Code's 5,000 characters", () => {
		for (const agent of TAKE_AGENTS.filter((a) => a.link)) {
			for (const skill of TAKE_SKILLS) {
				const href = takeLink(agent, skill.id)!;
				expect(decodeURIComponent(href.slice(agent.link!.length))).toBe(takePrompt(skill.id, agent.id));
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
		const prompt = takePrompt("review-pr", "claude");
		expect(prompt).toContain("/raw/main/src/skills/review-pr/SKILL.md");
		expect(prompt).toContain("Do not install or run anything before I confirm.");
	});

	it("writes each harness its own setup", () => {
		for (const host of HOST_IDS) {
			const prompt = takePrompt("verify", host);
			expect(prompt).toContain(`in ${HOST_INSTALL_BY_ID[host].name}.`);
			expect(prompt).toContain("Do not install or run anything before I confirm.");
		}
		expect(new Set(HOST_IDS.map((host) => takePrompt("verify", host))).size).toBe(HOST_IDS.length);
		expect(takePrompt("verify", "claude")).toContain(HOST_INSTALL_BY_ID.claude.copy);
		expect(takePrompt("verify", "devin")).toContain("devin plugins install https://github.com/");
		expect(takePrompt("verify", "pi")).toContain("pi install git:github.com/yonatangross/orchestkit");
	});

	it("names the card skill in a skills.sh command whose starter set lacks it", () => {
		for (const host of ["opencode", "muse", "agy"] as const) {
			for (const skill of TAKE_SKILLS) {
				const line = takePrompt(skill.id, host).split("\n").find((l) => l.includes("npx skills add"));
				expect(line).toContain(`-s ${skill.id}`);
			}
		}
	});

	it("knows which card skills the Codex pack ships", () => {
		const pack = readdirSync(resolve(__dirname, "../../../plugins/ork-codex/skills"));
		const shipped = TAKE_SKILLS.filter((s) => pack.includes(`ork-${s.id}`)).map((s) => s.id);
		expect([...CODEX_PACK_SKILLS].sort()).toEqual([...shipped].sort());
		expect(takePrompt("verify", "codex")).toContain("Then invoke $ork-verify");
		expect(takePrompt("cover", "codex")).toContain("does not include this skill");
		expect(takePrompt("cover", "codex")).toContain("npx skills add yonatangross/orchestkit -s cover");
		expect(takePrompt("cover", "codex")).not.toContain("codex plugin add");
	});

	it("has an official mark for every harness", () => {
		for (const host of HOST_IDS) expect(AGENT_MARKS[HARNESS_MARKS[host]].path.length).toBeGreaterThan(20);
	});
});

describe("TakeItWidget", () => {
	/** The logo each copy button and deep link carries. */
	const marks = (container: HTMLElement) =>
		[...container.querySelectorAll(".ork-take-btn, .ork-take-go")].map((el) =>
			el.querySelector("svg")?.getAttribute("data-mark"),
		);

	it("shows one lead card and a list of the other five", () => {
		render(<TakeItWidget />);
		expect(screen.getByRole("heading", { level: 2, name: "Take it to your agent" })).toBeTruthy();
		expect(screen.getByRole("article").textContent).toContain("review-pr");
		expect(screen.getAllByRole("listitem")).toHaveLength(5);
	});

	it("offers every harness as a radio, Claude Code picked", () => {
		render(<TakeItWidget />);
		const group = screen.getByRole("group", { name: "Your agent" });
		const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
		expect(radios.map((r) => r.value)).toEqual(HOST_IDS);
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

	it("puts the picked harness's logo on every button and copies its prompt", async () => {
		const { container } = render(<TakeItWidget />);
		for (const agent of TAKE_AGENTS) {
			fireEvent.click(screen.getByRole("radio", { name: agent.name }));
			const seen = marks(container);
			expect(seen.length).toBeGreaterThanOrEqual(TAKE_SKILLS.length);
			expect(new Set(seen)).toEqual(new Set([HARNESS_MARKS[agent.id]]));
			writeText.mockClear();
			fireEvent.click(screen.getByRole("button", { name: `Copy for ${agent.name}: verify` }));
			await flush();
			expect(writeText).toHaveBeenCalledWith(takePrompt("verify", agent.id));
			// The logo stays on the button in its copied state.
			expect(new Set(marks(container))).toEqual(new Set([HARNESS_MARKS[agent.id]]));
		}
	});

	it("copies the card's prompt and tracks a copy", async () => {
		render(<TakeItWidget />);
		fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code: verify" }));
		await flush();
		expect(writeText).toHaveBeenCalledWith(takePrompt("verify", "claude"));
		expect(track).toHaveBeenCalledWith("agent_card_copied", {
			site: "orchestkit",
			card: "verify",
			agent: "claude",
			action: "copy",
		});
		expect(screen.getByRole("status").textContent).toBe("Copied. Paste it into Claude Code");
		expect(screen.getByRole("button", { name: "Copied: verify" })).toBeTruthy();
	});

	it("does not carry Copied over to another harness", async () => {
		render(<TakeItWidget />);
		fireEvent.click(screen.getByRole("button", { name: "Copy for Claude Code: verify" }));
		await flush();
		fireEvent.click(screen.getByRole("radio", { name: "Cursor" }));
		expect(screen.queryByRole("button", { name: "Copied: verify" })).toBeNull();
		expect(screen.getByRole("button", { name: "Copy for Cursor: verify" })).toBeTruthy();
	});

	it("copies on a deep link click too, and tracks it as a deeplink", async () => {
		render(<TakeItWidget />);
		const link = screen.getByRole("link", { name: "Open in Claude Code: cover" });
		link.addEventListener("click", (event) => event.preventDefault());
		fireEvent.click(link);
		await flush();
		expect(writeText).toHaveBeenCalledWith(takePrompt("cover", "claude"));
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

	it("drops every link for a harness without a documented one, and remembers the pick", () => {
		window.history.replaceState(null, "", "/?view=humans#take");
		const { container } = render(<TakeItWidget />);
		fireEvent.click(screen.getByRole("radio", { name: "Devin" }));
		expect(links(container)).toHaveLength(0);
		expect(screen.getByRole("article").textContent).toContain("Copy for Devin");
		expect(screen.queryByRole("button", { name: "or copy the prompt" })).toBeNull();
		expect(localStorage.getItem(HARNESS_STORAGE_KEY)).toBe("devin");
		// The URL follows the pick and keeps the rest.
		expect(window.location.search + window.location.hash).toBe("?view=humans&host=devin#take");
		fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
		expect(window.location.search).toBe("?view=humans");
		// Picking a harness here is not one of the approved events.
		expect(track).not.toHaveBeenCalled();
	});

	it("starts from the stored pick", () => {
		localStorage.setItem(HARNESS_STORAGE_KEY, "cursor");
		const { container } = render(<TakeItWidget />);
		expect(links(container)[0].href.startsWith("cursor://")).toBe(true);
	});

	it("lets ?host= in the URL win over the stored pick, without storing it", () => {
		localStorage.setItem(HARNESS_STORAGE_KEY, "cursor");
		window.history.replaceState(null, "", "/?host=codex");
		const { container } = render(<TakeItWidget />);
		expect(links(container)[0].href.startsWith("codex://")).toBe(true);
		expect(localStorage.getItem(HARNESS_STORAGE_KEY)).toBe("cursor");
	});
});
