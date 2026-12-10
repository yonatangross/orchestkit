import { COUNTS, SITE } from "@/lib/constants";
import type { ChangelogEntry, SectionType } from "@/lib/generated/changelog-data";
import {
  CHANGELOG_CATEGORIES,
  type ChangelogCategory,
  changelogItemPr,
  entryHeadline,
  formatChangelogDate,
  isProductChangelogItem,
  parseChangelogItem,
  pickWhatsNewPreview,
  releaseSectionMix,
  sectionCategory,
} from "@/lib/changelog-format";

export type ChronoTone = SectionType | "live";

export type ChronoBoardCardModel = {
  id: string;
  title: string;
  description: string;
  date: string;
  status: string;
  tone: ChronoTone;
  active?: boolean;
  notesHref: string;
  diffHref?: string;
};

export const CHRONO_STATUS_LABEL: Record<ChronoTone, string> = {
  live: "Latest",
  added: "Added",
  fixed: "Fixed",
  changed: "Changed",
  removed: "Removed",
  deprecated: "Deprecated",
  security: "Security",
};

export function buildReleaseChronoCards({
  entries,
  counts = COUNTS,
  latestVersion = SITE.version,
  itemLimit = 3,
  floor,
}: {
  entries: ChangelogEntry[];
  counts?: { skills: number; agents: number; hooks: number };
  latestVersion?: string;
  itemLimit?: number;
  /** Lowest Claude Code version the release supports; shown on the live card so a raised floor is visible. */
  floor?: string;
}): ChronoBoardCardModel[] {
  const latest = entries[0];
  const preview = pickWhatsNewPreview(entries, itemLimit);
  const live: ChronoBoardCardModel = {
    id: `live-${latestVersion}`,
    title: `OrchestKit ${latestVersion} live`,
    description: `${counts.skills} skills · ${counts.agents} agents · ${counts.hooks} hooks${floor ? ` · Claude Code ${floor}+` : ""}`,
    date: latest ? formatChangelogDate(latest.date) : "",
    status: CHRONO_STATUS_LABEL.live,
    tone: "live",
    active: true,
    notesHref: latest ? `/changelog#${latest.version}` : "/changelog",
    diffHref: latest?.compareUrl || undefined,
  };

  if (!preview) return [live];

  const items = preview.items.map((row, index) => {
    const parsed = parseChangelogItem(row.item);
    const entry = preview.entry;
    const pr = changelogItemPr(row.item);
    return {
      id: `${entry.version}-${index}`,
      title: (pr && entry.notes?.entries[pr]?.title) || parsed.title,
      description: (pr && entry.notes?.entries[pr]?.note) || "",
      date: formatChangelogDate(entry.date),
      status: CHRONO_STATUS_LABEL[row.type],
      tone: row.type,
      notesHref: `/changelog#${entry.version}`,
      diffHref: parsed.issues[0]?.href ?? entry.compareUrl ?? undefined,
    } satisfies ChronoBoardCardModel;
  });

  return [live, ...items];
}

export function buildVersionChronoCards(
  entries: ChangelogEntry[],
  take = 5,
): ChronoBoardCardModel[] {
  return entries.slice(0, take).map((entry, index) => {
    const rows = entry.sections.flatMap((section) =>
      section.items.map((item) => ({
        type: section.type,
        category: sectionCategory(section),
        item,
      })),
    );
    const lead = rows.find((row) => isProductChangelogItem(row.item)) ?? rows[0];
    const mix = releaseSectionMix(entry);
    const tone: ChronoTone = index === 0 ? "live" : (lead?.type ?? "changed");
    const category: ChangelogCategory = lead?.category ?? "changed";
    const reviewedLead =
      (entry.notes?.lead && entry.notes.entries[entry.notes.lead]?.title) ||
      Object.values(entry.notes?.entries ?? {}).find(
        (e) => (e.impact === "notice" || e.impact === "breaking") && e.title,
      )?.title;
    const description = reviewedLead
      ? reviewedLead
      : lead
      ? entryHeadline([lead.item])
      : mix.map((item) => `${item.count} ${item.label}`).join(" · ") ||
        "Release notes";

    return {
      id: entry.version,
      title: entry.version,
      description,
      date: formatChangelogDate(entry.date),
      // Status speaks the changelog legend's words (Docs, not Changed).
      status:
        index === 0
          ? CHRONO_STATUS_LABEL.live
          : CHANGELOG_CATEGORIES[category].label,
      tone,
      active: index === 0,
      notesHref: `#${entry.version}`,
      diffHref: entry.compareUrl || undefined,
    };
  });
}
