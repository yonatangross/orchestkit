// "Take it to your agent": the agents a reader can pick, the skills on offer,
// the prompt a button copies and the deep link it may open. The widget and the
// agents view both render from this file. Approved design: round 2 mockup
// (operator, 2026-12-01).

import type { AgentMarkName } from "@/components/audience/agent-mark-data";
import { SITE } from "@/lib/constants";

export type TakeAgentId =
	| "claude"
	| "chatgpt"
	| "cursor"
	| "gemini"
	| "copilot"
	| "devin"
	| "windsurf"
	| "opencode";

export type TakeAgent = {
	id: TakeAgentId;
	name: string;
	mark: AgentMarkName;
	/**
	 * Prefix of a desktop deep link that pre-fills a prompt and sends nothing.
	 * Set only where the vendor documents the format (re-read 2026-12-01; no
	 * link was clicked on a device):
	 *   claude   Claude Code, https://code.claude.com/docs/en/deep-links
	 *   chatgpt  Codex app, https://learn.chatgpt.com/docs/reference/commands
	 *   cursor   https://docs.grok.com/build/agents-window/reference/deeplinks.md
	 * null means copy only.
	 */
	link: string | null;
};

export const TAKE_AGENTS: readonly TakeAgent[] = [
	{ id: "claude", name: "Claude Code", mark: "claude", link: "claude-cli://open?q=" },
	{ id: "chatgpt", name: "Codex", mark: "openai", link: "codex://new?prompt=" },
	{ id: "cursor", name: "Cursor", mark: "cursor", link: "cursor://anysphere.cursor-deeplink/prompt?text=" },
	{ id: "gemini", name: "Gemini", mark: "googlegemini", link: null },
	{ id: "copilot", name: "Copilot", mark: "githubcopilot", link: null },
	{ id: "devin", name: "Devin", mark: "devin", link: null },
	{ id: "windsurf", name: "Windsurf", mark: "windsurf", link: null },
	{ id: "opencode", name: "OpenCode", mark: "opencode", link: null },
];

export type TakeSkillId =
	| "review-pr"
	| "verify"
	| "brainstorm"
	| "fix-issue"
	| "cover"
	| "commit";

export type TakeSkill = { id: TakeSkillId; what: string };

/** The first entry is the lead card; the rest are the quiet list. */
export const TAKE_SKILLS: readonly [TakeSkill, ...TakeSkill[]] = [
	{ id: "review-pr", what: "Parallel reviewers on your PR. One verdict." },
	{ id: "verify", what: "Tests, security, types. Scored 0 to 10." },
	{ id: "brainstorm", what: "Ten ideas, filtered and challenged." },
	{ id: "fix-issue", what: "From issue to tested fix and PR." },
	{ id: "cover", what: "Writes the tests you are missing." },
	{ id: "commit", what: "Clean commits. Secrets blocked." },
];

export function skillSourceUrl(skill: TakeSkillId): string {
	return `${SITE.github}/raw/main/src/skills/${skill}/SKILL.md`;
}

export function takePrompt(skill: TakeSkillId): string {
	return [
		`I want to try the OrchestKit skill "${skill}".`,
		`1. Read it: ${skillSourceUrl(skill)}`,
		"2. Tell me what it does and what it would run in this repo.",
		`3. If I say yes, follow the install steps for this agent in ${SITE.domain}/llms.txt. If this agent is not listed there, say so.`,
		"Do not install or run anything before I confirm.",
	].join("\n");
}

export function takeLink(agent: TakeAgent, skill: TakeSkillId): string | null {
	return agent.link ? `${agent.link}${encodeURIComponent(takePrompt(skill))}` : null;
}
