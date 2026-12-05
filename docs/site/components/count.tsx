import {
	FACT_VALUES,
	type FactKey,
	SITE_FACTS,
} from "@/lib/generated/site-facts";

// Every count a page states renders from the generated facts (scripts/lib/site-facts.js),
// never from a typed number. scripts/check-docs-facts.mjs fails a governed page that types one.
// Keys: the short legacy names (skills, agents, hooks, commands, references, ork, ork-extras)
// and the dotted ones, e.g. "agents.byModel.sonnet", "mcpGrant.context7", "hooks.byEvent.Stop".
export function Count({ k }: { k: FactKey }) {
	return <>{FACT_VALUES[k]}</>;
}

/** The supported Claude Code floor (shared/cc-support.json supported_floor). */
export function MinCC() {
	return <>{SITE_FACTS.cc.floor}</>;
}

/** The newest Claude Code release OrchestKit has checked (shared/cc-support.json latest). */
export function LatestCC() {
	return <>{SITE_FACTS.cc.latest}</>;
}
