// "Take it to your agent": the harnesses a reader can pick, the skills on
// offer, the prompt a button copies and the deep link it may open. The widget
// and the agents view both render from this file. Approved design: round 2
// layout with the round 3 option B picker (operator, 2026-12-01).

import type { HostId } from "@/components/host-marks";
import { SITE } from "@/lib/constants";
import { HOST_INSTALLS, HOST_INSTALL_BY_ID, isSkillsShHost, withSkillsShExtras } from "@/lib/host-installs";

export type TakeAgent = {
	id: HostId;
	name: string;
	/**
	 * Prefix of a desktop deep link that pre-fills a prompt and sends nothing.
	 * Set only where the vendor documents the format (re-read 2026-12-01; no
	 * link was clicked on a device):
	 *   claude   Claude Code, https://code.claude.com/docs/en/deep-links
	 *   codex    Codex app, https://learn.chatgpt.com/docs/reference/commands
	 *   cursor   https://cursor.com/docs/reference/deeplinks.md
	 * null means copy only.
	 */
	link: string | null;
};

const DEEP_LINKS: Partial<Record<HostId, string>> = {
	claude: "claude-cli://open?q=",
	cursor: "cursor://anysphere.cursor-deeplink/prompt?text=",
	codex: "codex://new?prompt=",
};

/** The hosts of the "Install for" row, in its order. */
export const TAKE_AGENTS: readonly TakeAgent[] = HOST_INSTALLS.map(({ id, name }) => ({
	id,
	name,
	link: DEEP_LINKS[id] ?? null,
}));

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

/**
 * The card skills the ork-codex pack ships (plugins/ork-codex/skills/ork-<id>).
 * __tests__/take-it-widget.test.tsx compares this with that folder.
 */
export const CODEX_PACK_SKILLS: ReadonlySet<TakeSkillId> = new Set([
	"review-pr",
	"verify",
	"brainstorm",
	"commit",
]);

export function skillSourceUrl(skill: TakeSkillId): string {
	return `${SITE.github}/raw/main/src/skills/${skill}/SKILL.md`;
}

const indent = (lines: readonly string[]) => lines.map((line) => `   ${line}`);

/** Step 3 of the prompt: how this skill reaches this harness. */
function setupStep(host: HostId, skill: TakeSkillId): string[] {
	const spec = HOST_INSTALL_BY_ID[host];
	if (host === "codex" && !CODEX_PACK_SKILLS.has(skill)) {
		return [
			"3. The Codex pack (ork-codex) does not include this skill. If I say yes, add only this skill:",
			...indent([`npx skills add yonatangross/orchestkit -s ${skill}`]),
		];
	}
	const commands = spec.copy ? [spec.copy] : spec.commands;
	return [
		`3. If I say yes, set up OrchestKit for ${spec.name}. ${spec.where}`,
		// The skills.sh starter set does not hold every card, so name the skill.
		...indent(isSkillsShHost(host) ? commands.map((line) => withSkillsShExtras(line, [skill])) : commands),
		...(host === "codex" ? [`   Then invoke $ork-${skill}`] : []),
	];
}

export function takePrompt(skill: TakeSkillId, host: HostId): string {
	return [
		`I want to try the OrchestKit skill "${skill}" in ${HOST_INSTALL_BY_ID[host].name}.`,
		`1. Read it: ${skillSourceUrl(skill)}`,
		"2. Tell me what it does and what it would run in this repo.",
		...setupStep(host, skill),
		"Do not install or run anything before I confirm.",
	].join("\n");
}

export function takeLink(agent: TakeAgent, skill: TakeSkillId): string | null {
	return agent.link ? `${agent.link}${encodeURIComponent(takePrompt(skill, agent.id))}` : null;
}
