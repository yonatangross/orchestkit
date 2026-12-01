// The home page's agents view: one short Markdown document, rendered into the
// same HTML as the humans view and copied as is. Every fact comes from the data
// the humans view renders from (counts, host installs, recipes, skills), so the
// two cannot drift. Kept under AGENTS_VIEW_MAX_BYTES by a unit test.
//
// This is not the User-Agent Markdown at "/" (middleware.ts, /index.md), which
// is the long twin and is unchanged.

import { TAKE_SKILLS, skillSourceUrl } from "@/lib/agent-take";
import { COUNTS, SITE } from "@/lib/constants";
import { HOME_RECIPES } from "@/lib/home-recipes";
import { HOOKS_LIMIT, HOST_SUPPORT, hostSummary } from "@/lib/host-support";

export const AGENTS_VIEW_MAX_BYTES = 8 * 1024;

export const DOCS_MCP = {
	command: `claude mcp add --transport http orchestkit-docs ${SITE.domain}/api/mcp`,
	/** Pinned to the server's tools/list answer by __tests__/agents-view.test.ts. */
	toolCount: 5,
} as const;

export function buildAgentsViewMarkdown(): string {
	return [
		"---",
		`title: "${SITE.name}"`,
		`canonical: ${SITE.domain}`,
		`version: ${SITE.version}`,
		"---",
		"",
		`# ${SITE.name}`,
		`Free, open-source skill and agent library for ${hostSummary()}: ${COUNTS.skills} skills, ${COUNTS.agents} agents, ${COUNTS.hooks} hooks. MIT, no account.`,
		"",
		"## Install (Claude Code)",
		"```",
		SITE.installCommand,
		"```",
		"",
		"## Connect the docs MCP (read only)",
		"```",
		DOCS_MCP.command,
		"```",
		"",
		"## Other hosts",
		...HOST_SUPPORT.filter((host) => host.id !== "claude").map(
			(host) => `- ${host.name}: ${host.gets}. ${SITE.domain}/?host=${host.id}&view=humans`,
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
