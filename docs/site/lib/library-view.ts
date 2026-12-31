import type {
  LibraryItem,
  LibraryStationKey,
} from "@/lib/generated/library-data";

/** The kind filter as the section shows it (a segment of three). */
export type LibraryKind = "all" | "skill" | "agent";

export const LIBRARY_KINDS: readonly LibraryKind[] = [
  "all",
  "skill",
  "agent",
];

export const LIBRARY_KIND_LABEL: Record<LibraryKind, string> = {
  all: "All",
  skill: "Skills",
  agent: "Agents",
};

/** The rail order of the approved mockup: the run goes Ask to Remember. */
export const LIBRARY_STATION_ORDER: readonly LibraryStationKey[] = [
  "ask",
  "plan",
  "build",
  "guard",
  "check",
  "ship",
  "remember",
];

export function parseStationParam(
  value: string | null | undefined,
): LibraryStationKey | null {
  const hit = LIBRARY_STATION_ORDER.find((key) => key === value);
  return hit ?? null;
}

export function parseKindParam(value: string | null | undefined): LibraryKind {
  const hit = LIBRARY_KINDS.find((kind) => kind === value);
  return hit ?? "all";
}

/** Every item has a page to open. */
export function libraryItemHref(item: LibraryItem): string {
  return item.kind === "skill"
    ? `/docs/reference/skills/${item.name}`
    : `/docs/reference/agents/${item.name}`;
}

/** One line a row shows under its name. */
export function libraryItemNote(item: LibraryItem): string {
  return item.description;
}

/** Lower-cased text a search matches, built once on the server. */
export function libraryItemSearchText(item: LibraryItem): string {
  const keywords = item.kind === "agent" ? item.keywords.join(", ") : "";
  return `${item.name} ${libraryItemNote(item)} ${keywords}`.trim().toLowerCase();
}

export type LibraryFilter = {
  kind: LibraryKind;
  station: LibraryStationKey | null;
  query: string;
};

export function rowMatches(
  row: { kind: string; station: string; text: string },
  filter: LibraryFilter,
): boolean {
  if (filter.kind !== "all" && row.kind !== filter.kind) return false;
  if (filter.station && row.station !== filter.station) return false;
  const q = filter.query.trim().toLowerCase();
  return q === "" || row.text.includes(q);
}
