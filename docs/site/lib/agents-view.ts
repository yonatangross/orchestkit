// The home page's agents view: one short Markdown document per harness (the
// prerendered one is Claude Code's), rendered into the same HTML as the humans
// view and copied as is. Every fact comes from the data
// the humans view renders from (counts, host installs, recipes, skills), so the
// two cannot drift. Kept under AGENTS_VIEW_MAX_BYTES by a unit test.
//
// This is not the User-Agent Markdown at "/" (middleware.ts, /index.md), which
// is the long twin and is unchanged.

import type { HostId } from "@/components/host-marks";
import { TAKE_SKILLS, skillSourceUrl } from "@/lib/agent-take";
import { COUNTS, SITE } from "@/lib/constants";
import { HOME_RECIPES } from "@/lib/home-recipes";
import { HOST_INSTALL_BY_ID } from "@/lib/host-installs";
import { HOOKS_LIMIT, HOST_SUPPORT, hostSummary } from "@/lib/host-support";

export const AGENTS_VIEW_MAX_BYTES = 8 * 1024;

export const DOCS_MCP = {
	command: `claude mcp add --transport http orchestkit-docs ${SITE.domain}/api/mcp`,
	/** Pinned to the server's tools/list answer by __tests__/agents-view.test.ts. */
	toolCount: 3,
} as const;

export function buildAgentsViewMarkdown(host: HostId = "claude"): string {
	const picked = HOST_INSTALL_BY_ID[host];
	return [
		"---",
		`title: "${SITE.name}"`,
		`canonical: ${SITE.domain}`,
		`version: ${SITE.version}`,
		"---",
		"",
		`# ${SITE.name}`,
		`Free, open-source skill and agent library for ${hostSummary()}: ${COUNTS.skills} skills, ${COUNTS.agents} agents, ${COUNTS.hooks} hooks (optional, in ork-guards). MIT, no account.`,
		"",
		`## Install (${picked.name})`,
		// Claude Code's command speaks for itself; the others need the place.
		...(host === "claude" ? [] : [picked.where]),
		"```",
		picked.copy ?? picked.commands.join("\n"),
		"```",
		"",
		"## Connect the docs MCP (read only)",
		"```",
		DOCS_MCP.command,
		"```",
		"",
		"## Other hosts",
		...HOST_SUPPORT.filter((other) => other.id !== host).map(
			(other) => `- ${other.name}: ${other.gets}. ${SITE.domain}/?host=${other.id}&view=humans`,
		),
		"",
		"## Skills to try",
		...TAKE_SKILLS.flatMap((skill) => [`- ${skill.id}: ${skill.what}`, `  ${skillSourceUrl(skill.id)}`]),
		"",
		"## Recipes",
		...HOME_RECIPES.flatMap((recipe) => [`- ${recipe.title} (${recipe.cmd})`, `  ${SITE.domain}${recipe.href}`]),
		"",
		"## Read",
		"- Any docs page as Markdown: append .md, or send Accept: text/markdown",
		`- Ask a question: ${SITE.domain}/ask?query=...`,
		`- Search: ${SITE.domain}/api/search?query=...`,
		"",
		"## Constraints",
		`- ${HOOKS_LIMIT}`,
		`- On Claude Code: version ${SITE.ccVersion}.`,
		"",
		"## More",
		`- ${SITE.domain}/llms.txt`,
		`- ${SITE.domain}/llms-full.txt`,
		`- ${SITE.domain}/index.md`,
		`- ${SITE.domain}/.well-known/agent-skills/index.json`,
		`- Source: ${SITE.github}`,
	].join("\n");
}
