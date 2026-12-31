// What OrchestKit gives on each agent host, stated once for llms.txt and the
// home page (SEO PR-F, 15.11.2026). Every line comes from the repo:
// lib/host-installs.ts (hosts, order, install commands) and the install pages
// under content/docs/getting-started/ (hosts.mdx, cursor.mdx, codex.mdx,
// devin.mdx). OrchestKit has no hooks on any host. Change a host's support there first,
// then here; __tests__/seo-pr-f-cross-harness.test.tsx keeps ids and install
// commands in sync with HOST_INSTALLS.

import type { HostId } from "@/components/host-marks";
import { COUNTS } from "@/lib/constants";
import { HOST_INSTALLS, SKILLS_SH_STARTER } from "@/lib/host-installs";

export type HostSupport = {
	id: HostId;
	name: string;
	/** What the host loads, in plain words. */
	gets: string;
	/** The one-line install, as the install chip copies it. */
	install: string;
};

const starterSize = new Set(
	Array.from(SKILLS_SH_STARTER.matchAll(/\s-s\s+([\w-]+)/g), (match) => match[1]),
).size;

const GETS: Record<HostId, { gets: string }> = {
	claude: {
		gets: `the ork plugin: ${COUNTS.skills} skills and ${COUNTS.agents} agents`,
	},
	cursor: { gets: "the same ork plugin" },
	codex: { gets: "the portable ork-codex pack: workflows such as $ork-implement, plus Codex roles" },
	devin: { gets: "the ork plugin from git" },
	opencode: { gets: `Agent Skills through skills.sh (a starter set of ${starterSize})` },
	muse: { gets: "skills through .agents/skills" },
	pi: { gets: "skills through the shipped pi manifest" },
	agy: {
		gets: "skills through workspace .agents/skills, or skills and agents from the ork-agy plugin (agent tiers mapped to agy's)",
	},
};

export const HOST_SUPPORT: readonly HostSupport[] = HOST_INSTALLS.map((spec) => ({
	id: spec.id,
	name: spec.name,
	...GETS[spec.id],
	install: spec.copy ?? spec.commands.join(" && "),
}));

/** One phrase for every surface that says what OrchestKit is (SEO PR-G). */
export const PRODUCT_LINE = `a free, open-source library of skills and agents for ${hostSummary()}`;

/** "Claude Code, Cursor, Codex and 5 more" */
export function hostSummary(named = 3): string {
	const names = HOST_SUPPORT.slice(0, named).map((h) => h.name);
	const rest = HOST_SUPPORT.length - named;
	return rest > 0 ? `${names.join(", ")} and ${rest} more agent hosts` : names.join(", ");
}
