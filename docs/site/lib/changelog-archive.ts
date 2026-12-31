import { CHANGELOG_ENTRIES, type ChangelogEntry } from "@/lib/generated/changelog-data";
import { groupByImpact, stripMarkdown, type ImpactRow } from "@/lib/changelog-format";
import unpublished from "@/lib/versions-without-release.json";

// Historical gaps only. New releases get a link without a snapshot update.
const missing = new Set(unpublished);
const pageSize = 9;

type Kind = "read" | "breaking" | "new" | "small";
const highlights: Record<string, { kind: Kind; lead?: string; act?: boolean; action?: string }> = {
  "12.4.0": { kind: "read", act: false },
  "12.3.0": { kind: "new", lead: "5944" },
  "12.2.1": { kind: "read", lead: "5927", act: true,
    action: "The vulnerability scan script in the security-patterns skill no longer installs patches with `--fix`. It prints the commands. Run the ones you need yourself." },
  "12.2.0": { kind: "read", lead: "5867", act: true,
    action: "Update Claude Code to 2.1.350 or later before upgrading." },
  "12.1.0": { kind: "new", lead: "5819" },
  "12.0.0": { kind: "breaking", lead: "5760" },
  "11.1.0": { kind: "new" },
  "11.0.1": { kind: "small" },
  "11.0.0": { kind: "breaking" },
};

// v12.0.0 command migrations. Analytics is not user invocable.
const moves = [
  ["design-context-extract", "/ork:design-to-code extract <URL>"],
  ["distributed-systems", "/ork:python-backend"],
  ["prd-to-goal", "/ork:write-prd goal <PRD path>"],
  ["swarm-migrate", "/ork:conduct migrate <spec path>"],
  ["telemetry-inspect", "Ask for the analytics telemetry check in chat."],
  ["testing-e2e", "/ork:cover"],
  ["dream", "/ork:memory dream"],
  ["explore", "Ask for a map of the repository."],
  ["performance", "Ask to profile the slow operation."],
  ["release-sync", "Copy the changelog and notes to your publishing tools manually."],
];

function titleFor(row: ImpactRow) {
  if (row.note?.title) return row.note.title;
  const technical = /^\S+\/|^(?:pnpm|npm|npx|bun|git|uv|node|python3?|bash|curl|docker|ork)\s+[-\w]|^claude (?:-|mcp |plugin (?:install|add|list|update)\b)/;
  if (technical.test(row.title)) return row.title;
  return row.title.replace(/^[a-z]/, letter => letter.toUpperCase());
}

export function releaseView(entry: ChangelogEntry) {
  const { version, date, notes } = entry;
  const { breaking, notice, compat, hood } = groupByImpact(entry);
  const visible = [...breaking, ...notice, ...compat];
  // Prefer the reviewed lead. Otherwise surface a relevant source bullet
  // even when the original heading placed it under Miscellaneous.
  const highlight = highlights[version];
  const leadPr = notes ? notes.lead : highlight?.lead;
  const lead = [...visible, ...hood].find(row => row.pr === leadPr) ?? visible[0];
  const actions = [...new Set([
    ...(!notes && highlight?.action ? [highlight.action] : []),
    ...(notes?.breaking ?? []).map(item => item.do),
    ...visible.map(row => row.note?.do).filter((value): value is string => !!value),
  ])];
  const needed = actions.filter(action => !/^nothing\b/i.test(action));
  const kind: Kind = entry.breaking?.length || notes?.breaking?.length || breaking.length
    ? "breaking"
    : highlight?.kind ?? (needed.length || /^\d+\.0\.0$/.test(version) ? "read"
      : notice.length && entry.sections.some(section => section.type === "added") ? "new" : "small");
  const skills = notes?.counts?.metrics.find(metric => metric.key === "skills");
  const bars = lead?.note?.viz;
  const metric = skills?.before != null && skills.after != null
    ? [skills.before, skills.after, skills.label]
    : bars?.kind === "bars" ? [bars.from, bars.to, bars.unit] : null;
  const compact = (row: ImpactRow) => ({
    title: titleFor(row), pr: row.pr, note: row.note?.note,
  });
  return {
    version, date, kind, metric, published: !missing.has(version),
    compareUrl: missing.has(version) && entry.compareUrl.startsWith("https://github.com/yonatangross/orchestkit/compare/")
      ? entry.compareUrl : undefined,
    act: kind === "breaking" || (highlight?.act ?? (kind === "read")),
    breakingLines: entry.breaking?.map(line => stripMarkdown(line, true)) ?? [],
    title: (lead && titleFor(lead)) || notes?.summary?.[0]?.label || (hood.length ? "Project changes" : version),
    description: lead?.note?.note,
    summary: notes?.summary,
    breaking: notes?.breaking,
    also: visible.filter(row => row !== lead).map(compact),
    actions: needed.length ? needed : actions.slice(0, 1),
    hood: hood.filter(row => row !== lead).map(compact),
    leadPr: lead?.pr,
    moves: version === "12.0.0" ? moves : undefined,
  };
}

export type Release = ReturnType<typeof releaseView>;
export type ReleasePage = { entries: Release[]; total: number; offset: number };

const index = CHANGELOG_ENTRIES.map(releaseView).map(release => ({
  release,
  text: [
    release.version, release.date, release.title, release.description, release.leadPr,
    ...release.actions, ...release.breakingLines,
    ...(release.moves ?? []).flatMap(([before, now]) => ["/ork:" + before, now]),
    ...(release.summary ?? []).flatMap(row => [row.label, row.text]),
    ...(release.breaking ?? []).flatMap(row => [row.what, row.check]),
    ...[...release.also, ...release.hood].flatMap(row => [row.pr, row.title, row.note]),
  ].join("\n").toLowerCase(),
}));

export function releasePage(params = new URLSearchParams()): ReleasePage {
  const query = params.get("q")?.slice(0, 100).trim().toLowerCase();
  const filter = params.get("filter");
  const matches = index.filter(({ release, text }) => {
    if (query && !text.includes(query)) return false;
    if (filter === "act") return release.act;
    return filter !== "new" || release.kind === "new";
  });
  const target = params.get("version");
  const offset = target ? Math.max(0, matches.findIndex(({ release }) => release.version === target))
    : Math.min(matches.length, Math.max(0, parseInt(params.get("offset") ?? "", 10) || 0));
  return {
    offset, total: matches.length,
    entries: matches.slice(offset, offset + (offset ? 3 * pageSize : pageSize)).map(({ release }) => release),
  };
}
