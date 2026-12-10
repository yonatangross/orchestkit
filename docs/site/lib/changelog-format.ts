import type {
  ChangelogEntry,
  ChangelogSection,
  ReleaseImpact,
  ReleaseNoteEntry,
  SectionType,
} from "@/lib/generated/changelog-data";

/** The legend's vocabulary. Docs is split out of the generator's "changed". */
export type ChangelogCategory = SectionType | "docs";

type CategoryMeta = { label: string; glyph: string; hint: string };

/**
 * The one table the legend, the section headings under each release and the
 * per-item icons all read. Row order is legend order.
 */
export const CHANGELOG_CATEGORIES: Record<ChangelogCategory, CategoryMeta> = {
  added: { label: "Added", glyph: "🎯", hint: "new capability" },
  fixed: { label: "Fixed", glyph: "✅", hint: "a bug closed" },
  changed: { label: "Changed", glyph: "🔄", hint: "behavior or plumbing" },
  docs: { label: "Docs", glyph: "📜", hint: "no runtime change" },
  removed: { label: "Removed", glyph: "❌", hint: "gone, check your usage" },
  deprecated: { label: "Deprecated", glyph: "⚠️", hint: "still works, going away" },
  security: { label: "Security", glyph: "🚨", hint: "read before you upgrade" },
};

/**
 * Release-please and Keep a Changelog section names, lowercased, mapped to a
 * legend category. Unknown headings fall back to the generator's section type.
 */
export const SECTION_HEADING_CATEGORY: Record<string, ChangelogCategory> = {
  features: "added",
  added: "added",
  "bug fixes": "fixed",
  fixed: "fixed",
  miscellaneous: "changed",
  "code refactoring": "changed",
  performance: "changed",
  "ci/cd": "changed",
  changed: "changed",
  documentation: "docs",
  removed: "removed",
  deprecated: "deprecated",
  security: "security",
};

export function sectionCategory(
  section: Pick<ChangelogSection, "type" | "heading">,
): ChangelogCategory {
  return SECTION_HEADING_CATEGORY[section.heading.trim().toLowerCase()] ?? section.type;
}

export type ReleaseGroup = {
  category: ChangelogCategory;
  label: string;
  glyph: string;
  items: string[];
};

/** One group per category, in first-seen order: Miscellaneous + CI/CD read as one Changed. */
export function groupReleaseSections(entry: ChangelogEntry): ReleaseGroup[] {
  const groups = new Map<ChangelogCategory, ReleaseGroup>();
  for (const s of entry.sections) {
    const category = sectionCategory(s);
    const group = groups.get(category);
    if (group) {
      group.items.push(...s.items);
    } else {
      const { label, glyph } = CHANGELOG_CATEGORIES[category];
      groups.set(category, { category, label, glyph, items: [...s.items] });
    }
  }
  return [...groups.values()];
}

/** Theme-aware tags: fd-* / george text tokens, not raw Tailwind 400s. */
export const TAG_BG: Record<ChangelogCategory, string> = {
  added: "bg-[var(--color-fd-primary-10)] text-fd-primary",
  changed: "bg-fd-muted text-fd-foreground",
  docs: "bg-fd-muted text-fd-muted-foreground",
  fixed: "bg-fd-muted text-[var(--yy-george-cool-text)]",
  deprecated: "bg-fd-muted text-[var(--yy-george-warm-text)]",
  removed: "bg-fd-muted text-fd-error",
  security: "border border-fd-error/40 bg-fd-muted text-fd-error",
};

const PLUMBING_PREFIX =
  /^(build|ci|chore|docs|style|test|refactor|cc)(\(.+\))?:/i;

export function isProductChangelogItem(text: string): boolean {
  return !PLUMBING_PREFIX.test(stripMarkdown(text.split("\n")[0]));
}

export type WhatsNewPreviewItem = { type: SectionType; item: string };

export function pickWhatsNewPreview(
  entries: ChangelogEntry[],
  count = 3,
): { entry: ChangelogEntry; items: WhatsNewPreviewItem[] } | null {
  for (const entry of entries) {
    const items = entry.sections.flatMap((s) =>
      s.items
        .filter(isProductChangelogItem)
        .map((item) => ({ type: s.type, item })),
    );
    if (items.length > 0) {
      return { entry, items: items.slice(0, count) };
    }
  }
  const latest = entries[0];
  if (!latest) return null;
  return {
    entry: latest,
    items: latest.sections
      .flatMap((s) => s.items.map((item) => ({ type: s.type, item })))
      .slice(0, count),
  };
}

export function formatChangelogDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${months[parseInt(month, 10) - 1]} ${parseInt(day, 10)}, ${year}`;
}

export function markdownInline(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer" class="text-fd-primary hover:underline">$1</a>',
    )
    .replace(/\*\*([^*]+)\*\*/g, '<strong class="text-fd-foreground/90">$1</strong>')
    .replace(
      /`([^`]+)`/g,
      '<code class="text-[11px] bg-fd-muted/50 px-1 py-px rounded text-fd-foreground/80">$1</code>',
    );
}

export function stripMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export function entryHeadline(items: string[]): string {
  const first = items[0];
  if (!first) return "Release notes";
  const line = stripMarkdown(first.split("\n")[0]);
  return line.length > 96 ? `${line.slice(0, 93)}…` : line;
}

/** A commit's own leading emoji would compete with the legend glyph, so it is dropped. */
const LEADING_EMOJI = /^(?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}][\u{FE0F}\u{200D}]*)+\s*/u;

export type ChangelogRef = { label: string; href: string };

export type ParsedChange = {
  scope: string | null;
  title: string;
  issues: ChangelogRef[];
  shas: ChangelogRef[];
};

export function parseChangelogItem(raw: string): ParsedChange {
  const line = raw.split("\n")[0];
  const refs: ChangelogRef[] = [];
  const withoutLinks = line.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_m, label: string, href: string) => {
      refs.push({ label, href });
      return "";
    },
  );
  const issues = refs.filter(
    (r) => /\/issues\/|\/pull\//.test(r.href) || r.label.startsWith("#"),
  );
  const shas = refs.filter((r) => /\/commit\//.test(r.href));
  const titlePlain = stripMarkdown(withoutLinks)
    .replace(/\(\s*,\s*\)/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/,?\s*close\s*$/i, "")
    .replace(/[,\s]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const scopeMatch = titlePlain.match(/^([a-z][a-z0-9-]*)(?:\([^)]+\))?:\s*(.+)$/i);
  const scope = scopeMatch ? scopeMatch[1].toLowerCase() : null;
  const title = (scopeMatch ? scopeMatch[2] : titlePlain).replace(LEADING_EMOJI, "");
  return { scope, title, issues, shas };
}

export type ReleaseMixItem = {
  category: ChangelogCategory;
  label: string;
  count: number;
};

export function releaseSectionMix(entry: ChangelogEntry): ReleaseMixItem[] {
  return groupReleaseSections(entry).map(({ category, label, items }) => ({
    category,
    label,
    count: items.length,
  }));
}

export function releaseItemCount(entry: ChangelogEntry): number {
  return entry.sections.reduce((sum, s) => sum + s.items.length, 0);
}

export const HOW_TO_READ = (
  Object.entries(CHANGELOG_CATEGORIES) as [ChangelogCategory, CategoryMeta][]
).map(([category, meta]) => ({ category, ...meta }));

/**
 * The impact tiers of a release with reviewed notes. Closed status set: each
 * tier is a color token, an emoji and a word, never color alone.
 */
export const RELEASE_IMPACT: Record<
  ReleaseImpact,
  { emoji: string; label: string; textClass: string; swatch: string }
> = {
  breaking: { emoji: "🚨", label: "Breaking", textClass: "text-fd-error", swatch: "var(--color-fd-error)" },
  notice: { emoji: "🔥", label: "You will notice", textClass: "text-fd-warning", swatch: "var(--color-fd-warning)" },
  compat: { emoji: "⚠️", label: "Compatibility", textClass: "text-fd-info", swatch: "var(--color-fd-info)" },
  hood: { emoji: "ℹ️", label: "Under the hood", textClass: "text-fd-muted-foreground", swatch: "var(--color-fd-muted-foreground)" },
};

export const IMPACT_ORDER: ReleaseImpact[] = ["breaking", "notice", "compat", "hood"];

/** The first PR or issue number a changelog bullet links to, or null. */
export function changelogItemPr(raw: string): string | null {
  const ref = parseChangelogItem(raw).issues[0];
  const m = ref?.label.match(/^#?(\d+)$/);
  return m ? m[1] : null;
}

export type ImpactRow = {
  pr: string | null;
  title: string;
  href: string | null;
  note: ReleaseNoteEntry | null;
};

/**
 * Joins a release's changelog bullets to its reviewed notes by PR number and
 * groups them by impact. A bullet with no note keeps its own title and shows
 * no prose. A bullet that has a PR but no key in the notes is grouped as
 * "hood" when its commit prefix is plumbing, else as "notice".
 */
export function groupByImpact(entry: ChangelogEntry): Record<ReleaseImpact, ImpactRow[]> {
  const out: Record<ReleaseImpact, ImpactRow[]> = { breaking: [], notice: [], compat: [], hood: [] };
  const notes = entry.notes?.entries ?? {};
  for (const section of entry.sections) {
    for (const raw of section.items) {
      const parsed = parseChangelogItem(raw);
      const pr = changelogItemPr(raw);
      const note = pr ? (notes[pr] ?? null) : null;
      const impact: ReleaseImpact = note
        ? note.impact
        : isProductChangelogItem(raw) ? "notice" : "hood";
      out[impact].push({
        pr,
        title: note?.title ?? parsed.title,
        href: parsed.issues[0]?.href ?? null,
        note,
      });
    }
  }
  const lead = entry.notes?.lead;
  if (lead) for (const rows of Object.values(out)) rows.sort((a, b) => Number(b.pr === lead) - Number(a.pr === lead));
  return out;
}

/** "major" for X.0.0, "minor" for X.Y.0, else "patch". */
export function releaseKind(version: string): "major" | "minor" | "patch" {
  const m = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return "patch";
  if (m[2] === "0" && m[3] === "0") return "major";
  return m[3] === "0" ? "minor" : "patch";
}
