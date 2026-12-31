import {
  LIBRARY_ITEMS,
  type LibraryItem,
  type LibraryStationKey,
} from "@/lib/generated/library-data";

/**
 * The one replayed run: `/ork:implement add dark mode support to the
 * dashboard`, 11 lines (7 skills, 4 agents). Every line is a real (docs-facts-ignore: line counts of one replayed run, not the catalog)
 * library item; the drift test checks each id and station against the
 * generated data. Copy is the approved frame's, word for word.
 */
export type RunLine = {
  kind: "skill" | "agent";
  name: string;
  note: string;
  station: LibraryStationKey;
};

export const RUN_PROMPT = "/ork:implement add dark mode support to the dashboard";
export const RUN_DONE = "Done. 11 library items took part in this run.";

export const RUN: readonly RunLine[] = [
  { kind: "skill", name: "implement", note: "loaded, model sonnet", station: "build" },
  { kind: "skill", name: "brainstorm", note: "weighs the options first", station: "plan" },
  { kind: "skill", name: "design-to-code", note: "extract mode reads the existing design tokens", station: "build" },
  { kind: "agent", name: "frontend-ui-developer", note: "dispatched, model inherit", station: "build" },
  { kind: "agent", name: "backend-system-architect", note: "dispatched, model inherit", station: "build" },
  { kind: "agent", name: "test-generator", note: "dispatched, model sonnet", station: "check" },
  { kind: "agent", name: "security-auditor", note: "dispatched, model opus", station: "guard" },
  { kind: "skill", name: "component-search", note: "preloaded by frontend-ui-developer", station: "build" },
  { kind: "skill", name: "verify", note: "grades the work for merge", station: "check" },
  { kind: "skill", name: "commit", note: "writes a Conventional Commit", station: "ship" },
  { kind: "skill", name: "memory", note: "stores the decision", station: "remember" },
];

/** The library item a run line stands for, or undefined if the data drifted. */
export function resolveRunLine(line: RunLine): LibraryItem | undefined {
  return LIBRARY_ITEMS.find((item) => item.kind === line.kind && item.name === line.name);
}
