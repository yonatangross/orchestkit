import type {
  ChangelogEntry,
  ReleaseImpact,
  ReleaseNoteEntry,
  SectionType,
} from "@/lib/generated/changelog-data";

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

export function stripMarkdown(text: string, keepCode = false): string {
  const plain = text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();
  return keepCode ? plain : plain.replace(/`([^`]+)`/g, "$1");
}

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
  // Keep every reference for the links, even when a citation group is
  // removed from the title. Inline labels remain part of the sentence.
  const refs = Array.from(line.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g),
    ([, label, href]) => ({ label, href }));
  const withoutLinks = line
    .replace(/\(\s*\[[^\]]+\]\([^)]+\)(?:\s*(?:,\s*)?\[[^\]]+\]\([^)]+\))*\s*\)/g, "")
    .replace(/\bcloses?\s+\[[^\]]+\]\([^)]+\)(?:[ ,]+\[[^\]]+\]\([^)]+\))*/gi, "");
  const issues = refs.filter(
    (r) => /\/issues\/|\/pull\//.test(r.href) || r.label.startsWith("#"),
  );
  const shas = refs.filter((r) => /\/commit\//.test(r.href));
  const titlePlain = stripMarkdown(withoutLinks)
    .replace(/\(\s*,\s*\)/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    // The next pass already trims commas and whitespace before the keyword.
    .replace(/\bcloses?\s*$/i, "")
    .replace(/[,\s]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const scopeMatch = titlePlain.match(/^([a-z][a-z0-9-]*)(?:\([^)]+\))?:\s*(.+)$/i);
  const scope = scopeMatch ? scopeMatch[1].toLowerCase() : null;
  const title = (scopeMatch ? scopeMatch[2] : titlePlain).replace(LEADING_EMOJI, "");
  return { scope, title, issues, shas };
}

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
    const internal = /^(Miscellaneous|Documentation|CI\/CD|Build System|Code Refactoring)$/i.test(section.heading);
    for (const raw of section.items) {
      const parsed = parseChangelogItem(raw);
      const pr = changelogItemPr(raw);
      const note = pr ? (notes[pr] ?? null) : null;
      const impact: ReleaseImpact = note
        ? note.impact
        : !internal && isProductChangelogItem(raw) ? "notice" : "hood";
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
