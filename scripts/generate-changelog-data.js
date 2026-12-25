#!/usr/bin/env node
/**
 * Parses CHANGELOG.md (Keep a Changelog format) into a typed TypeScript data file.
 * Output: docs/site/lib/generated/changelog-data.ts
 */

const fs = require("fs");
const path = require("path");

// CHANGELOG_DATA_ROOT mirrors WHATS_NEW_ROOT in stamp-whats-new.mjs, and exists
// for the same reason: release-please.yml copies these generators OUT of the
// workspace before checking out the release branch, so it never executes code
// from an unprotected branch with the App token in scope. A trusted copy run
// from $RUNNER_TEMP would otherwise resolve ROOT to $RUNNER_TEMP/.. and write
// its output nowhere useful.
const ROOT = process.env.CHANGELOG_DATA_ROOT || path.resolve(__dirname, "..");
const INPUT = path.join(ROOT, "CHANGELOG.md");
const OUTPUT = path.join(ROOT, "docs/site/lib/generated/changelog-data.ts");

const raw = fs.readFileSync(INPUT, "utf-8");
const lines = raw.split("\n");

// Parse link references at the bottom: [VERSION]: url
const linkRefs = {};
for (const line of lines) {
  const m = line.match(/^\[([^\]]+)\]:\s*(.+)$/);
  if (m) linkRefs[m[1]] = m[2].trim();
}

const SECTION_TYPES = new Set([
  "added",
  "fixed",
  "changed",
  "removed",
  "deprecated",
  "security",
]);

// Map release-please section names to Keep a Changelog types
const SECTION_ALIASES = {
  features: "added",
  "bug fixes": "fixed",
  miscellaneous: "changed",
  documentation: "changed",
  "code refactoring": "changed",
  performance: "changed",
  "ci/cd": "changed",
  "build system": "changed",
  reverts: "changed",
};

const entries = [];
let current = null;
let currentSection = null;
let inBreaking = false;

for (const source of lines) {
  const line = source.replace(/\s*\[deploy\]/gi, "");
  // Version header — two formats:
  //   Keep a Changelog: ## [6.0.16] - 2026-02-16
  //   Release-please:   ## [7.16.0](https://...) (2026-03-20)
  const versionMatch = line.match(
    /^## \[([^\]]+)\](?:\(([^)]*)\))?\s*[-–—]?\s*\(?(\d{4}-\d{2}-\d{2})\)?/
  );
  if (versionMatch) {
    if (current) entries.push(current);
    const version = versionMatch[1];
    current = {
      version,
      date: versionMatch[3],
      compareUrl: versionMatch[2] || linkRefs[version] || "",
      sections: [],
    };
    currentSection = null;
    inBreaking = false;
    continue;
  }

  // Section header: ### Added, ### Fixed, ### Features, ### Bug Fixes, etc.
  const sectionMatch = line.match(/^### (.+)$/);
  if (sectionMatch && current) {
    inBreaking = /^(?:⚠️?\s*)?breaking changes\b/i.test(sectionMatch[1].trim());
    const rawType = sectionMatch[1].toLowerCase().trim();
    const type = SECTION_ALIASES[rawType] || rawType;
    if (SECTION_TYPES.has(type)) {
      currentSection = {
        type,
        heading: sectionMatch[1].trim(),
        items: [],
      };
      current.sections.push(currentSection);
    } else {
      currentSection = null;
    }
    continue;
  }

  // Bullet item (- or * prefix)
  const bulletMatch = line.match(/^[-*] (.+)/);
  if (inBreaking && current) {
    if (bulletMatch) (current.breaking ??= []).push(bulletMatch[1]);
    else if (/^\s+\S/.test(line) && current.breaking?.length) {
      current.breaking[current.breaking.length - 1] += " " + line.trim();
    }
  } else if (bulletMatch && currentSection) {
    currentSection.items.push(bulletMatch[1]);
  } else if (line.match(/^\s+[-*] /) && currentSection && currentSection.items.length > 0) {
    // Sub-bullet — append to last item
    currentSection.items[currentSection.items.length - 1] += "\n" + line;
  }
}

if (current) entries.push(current);

// Some versions have two headings. Retain every distinct change in source order.
const byVersion = new Map();
for (const entry of entries) {
  if (entry.version === "Unreleased" && !entry.sections.length) continue;
  const previous = byVersion.get(entry.version);
  if (!previous) {
    byVersion.set(entry.version, entry);
    continue;
  }
  if (entry.breaking) {
    previous.breaking = [...new Set([...(previous.breaking ?? []), ...entry.breaking])];
  }
  const seen = new Set(previous.sections.flatMap(section => section.items));
  for (const section of entry.sections) {
    const items = section.items.filter(item => !seen.has(item));
    if (items.length) previous.sections.push({ ...section, items });
    for (const item of items) seen.add(item);
  }
}

// Two tags have no source heading. Only supplement the project archive,
// never the small fixture changelogs used to exercise this parser.
if (fs.existsSync(path.join(ROOT, "docs/site/lib/versions-without-release.json"))) {
  for (const [version, date] of [["9.8.1", "2026-09-29"], ["7.0.0-rc.1", "2026-03-01"]]) {
    if (!byVersion.has(version)) byVersion.set(version, { version, date, compareUrl: "", sections: [] });
  }
  // Stable users first encountered the alpha's command rename at 10.0.0.
  const ten = byVersion.get("10.0.0");
  const rename = byVersion.get("10.0.0-alpha")?.breaking?.find(line => line.includes("/ork:quickviz"));
  if (ten && rename) ten.breaking ??= [rename];

  // 6.0.0 used a bold bullet instead of a separate breaking section.
  const six = byVersion.get("6.0.0");
  const plugins = six?.sections.flatMap(section => section.items).find(item => item.startsWith("**Breaking**:"));
  // The first line already supplies the headline. Show the two options below it.
  if (six && plugins) six.breaking ??= plugins.split("\n").slice(1).map(line => line.replace(/^\s*- /, ""));

  // The source records the preparation date. GitHub published after rc.1.
  const stable = byVersion.get("7.0.0");
  if (stable?.date === "2026-02-26") stable.date = "2026-03-03";
}

const numeric = new Intl.Collator("en", { numeric: true });
const filtered = [...byVersion.values()].sort((a, b) => {
  const [av, preA] = a.version.split("-", 2);
  const [bv, preB] = b.version.split("-", 2);
  return b.date.localeCompare(a.date) || numeric.compare(bv, av) ||
    Number(!!preA) - Number(!!preB) || numeric.compare(preB ?? "", preA ?? "");
});

// Reviewed per-release notes: release-notes/v<version>.json next to CHANGELOG.md.
// A file is published only when it says `"reviewed": true`; a draft from
// scripts/release-notes-draft.mjs never reaches the site. The file name must
// match its own version. Data only: nothing in it is executed.
const NOTES_DIR = path.join(ROOT, "release-notes");
if (fs.existsSync(NOTES_DIR)) {
  for (const file of fs.readdirSync(NOTES_DIR).sort()) {
    const m = file.match(/^v(.+)\.json$/);
    if (!m) continue;
    const notes = JSON.parse(fs.readFileSync(path.join(NOTES_DIR, file), "utf-8"));
    if (notes.version !== m[1]) {
      throw new Error(`release-notes/${file}: version "${notes.version}" does not match the file name`);
    }
    if (notes.reviewed !== true) continue;
    const entry = filtered.find((e) => e.version === m[1]);
    if (entry) entry.notes = notes;
  }
}

// Generate TypeScript output
const ts = `// AUTO-GENERATED by scripts/generate-changelog-data.js
// DO NOT EDIT MANUALLY — your changes will be overwritten.

export type SectionType = "added" | "fixed" | "changed" | "removed" | "deprecated" | "security";

export interface ChangelogSection {
  type: SectionType;
  heading: string;
  items: string[];
}

export type ReleaseImpact = "breaking" | "notice" | "compat" | "hood";

export type ReleaseViz =
  | { kind: "bars"; from: number; to: number; unit: string }
  | { kind: "chips"; items: string[] }
  | { kind: "path" };

export interface ReleaseNoteEntry {
  impact: ReleaseImpact;
  /** A reviewed human title. Without one the changelog bullet's own title shows. */
  title?: string;
  note?: string;
  do?: string;
  viz?: ReleaseViz;
}

export interface ReleaseBreaking {
  what: string;
  do: string;
  check: string;
  flow?: { floor: string; checkCommand: string; updateCommand: string };
  links: { label: string; href: string }[];
}

export interface ReleaseMetric {
  key: string;
  label: string;
  before: number | null;
  after: number | null;
  status: "measured" | "not-measured";
}

export interface ReleaseNotes {
  version: string;
  reviewed: true;
  /** PR key of the headline entry: shown first in its tier and on the activity card. */
  lead?: string;
  summary?: { label: string; text: string }[];
  breaking?: ReleaseBreaking[];
  counts?: { source: string; beforeLabel: string; afterLabel: string; metrics: ReleaseMetric[] };
  /** Reserved for the TESTDIET design: measured numbers per release. Always null until it lands. */
  measured?: unknown;
  /** Keyed by PR number. An entry with no key here shows its title only. */
  entries: Record<string, ReleaseNoteEntry>;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  compareUrl: string;
  sections: ChangelogSection[];
  breaking?: string[];
  notes?: ReleaseNotes;
}

export const CHANGELOG_ENTRIES: ChangelogEntry[] = ${JSON.stringify(filtered, null, 2)};
`;

fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
fs.writeFileSync(OUTPUT, ts, "utf-8");

console.log(
  `  Generated changelog-data.ts (${filtered.length} versions)`
);
