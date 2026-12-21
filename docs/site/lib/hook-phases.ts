import { HOOK_EVENT_PAGES, type HookEventPage } from "@/lib/hook-events";

export type HookPhaseId = "session" | "tools";

export type HookPhase = {
	id: HookPhaseId;
	label: string;
	blurb: string;
	slugs: readonly string[];
};

/**
 * Hook event pages grouped by phase.
 * Every hook event page (except index/spotlights) must land in one phase.
 */
export const HOOK_PHASES: readonly HookPhase[] = [
	{
		id: "session",
		label: "Session",
		blurb: "The automatic session handoff: write it as a session ends, read one line at the start.",
		slugs: ["session-start", "session-end", "pre-compact", "stop"],
	},
	{
		id: "tools",
		label: "Tools",
		blurb: "Check skill commands and tool calls before they run, then handle tool output.",
		slugs: ["pre-skill-shell-command", "pre-tool-use", "elicitation", "post-tool-use"],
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
