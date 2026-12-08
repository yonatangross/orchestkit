import { HOOK_EVENT_PAGES, type HookEventPage } from "@/lib/hook-events";

export type HookPhaseId = "tools";

export type HookPhase = {
	id: HookPhaseId;
	label: string;
	blurb: string;
	slugs: readonly string[];
};

/**
 * Hook event pages grouped by phase. After the hook cut only three events keep
 * a page (PreToolUse, Elicitation and PostToolUse), so there is one phase. Every hook event
 * page (except index/spotlights) must land in one phase.
 */
export const HOOK_PHASES: readonly HookPhase[] = [
	{
		id: "tools",
		label: "Tools",
		blurb: "Guards before a tool runs, output handling after.",
		slugs: ["pre-tool-use", "elicitation", "post-tool-use"],
	},
];

export type HookPhaseGroup = HookPhase & { events: HookEventPage[] };

export function groupedHookEvents(): HookPhaseGroup[] {
	const bySlug = new Map(HOOK_EVENT_PAGES.map((event) => [event.slug, event]));
	return HOOK_PHASES.map((phase) => ({
		...phase,
		events: phase.slugs
			.map((slug) => bySlug.get(slug))
			.filter((event): event is HookEventPage => Boolean(event)),
	}));
}
