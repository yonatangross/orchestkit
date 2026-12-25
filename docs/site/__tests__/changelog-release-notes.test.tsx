import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANGELOG_ENTRIES } from "@/lib/generated/changelog-data";
import { groupByImpact } from "@/lib/changelog-format";

const NOTES_DIR = join(__dirname, "..", "..", "..", "release-notes");
const entry = (v: string) => {
  const e = CHANGELOG_ENTRIES.find((x) => x.version === v);
  if (!e) throw new Error(`no changelog entry ${v}`);
  return e;
};

describe("release-notes data files", () => {
  const files = readdirSync(NOTES_DIR).filter((f) => /^v.+\.json$/.test(f));
  it("has the three reviewed example releases", () => {
    expect(files.sort()).toEqual(["v10.25.4.json", "v10.25.5.json", "v11.0.0.json"]);
  });
  it.each(files)("%s: name matches version, reviewed, every key is a PR in the changelog", (f) => {
    const notes = JSON.parse(readFileSync(join(NOTES_DIR, f), "utf-8"));
    expect(f).toBe(`v${notes.version}.json`);
    expect(notes.reviewed).toBe(true);
    expect(notes).toHaveProperty("measured");
    const prs = new Set(
      entry(notes.version).sections.flatMap((s) =>
        s.items.map((i) => i.match(/\/(?:issues|pull)\/(\d+)\)/)?.[1]),
      ),
    );
    for (const pr of Object.keys(notes.entries)) expect(prs.has(pr), `#${pr} not in CHANGELOG ${notes.version}`).toBe(true);
    for (const pr of prs) if (pr) expect(notes.entries[pr], `#${pr} has no note entry`).toBeDefined();
  });
  it("uses no em or en dash and no double hyphen in prose", () => {
    for (const f of files) {
      const raw = readFileSync(join(NOTES_DIR, f), "utf-8");
      expect(raw).not.toMatch(/[—–]|\s--\s/);
    }
  });
});

describe("release impact join", () => {
  it("groups 11.0.0 by impact with the reviewed titles", () => {
    const g = groupByImpact(entry("11.0.0"));
    expect(g.notice.map((r) => r.pr)).toEqual(expect.arrayContaining(["5665", "5654", "5666", "5656", "5655"]));
    expect(g.compat.map((r) => r.pr)).toEqual(["5653"]);
    expect(g.hood).toHaveLength(7);
    expect(g.notice.find((r) => r.pr === "5665")?.title).toBe("Hooks cut to the ones that prevent harm");
  });
  it("the lead entry comes first in its tier", () => {
    const g = groupByImpact(entry("11.0.0"));
    expect(g.notice[0].pr).toBe("5665");
  });
  it("a bullet with no note keeps its own title and has no prose", () => {
    const base = entry("10.25.5");
    const g = groupByImpact({ ...base, notes: { ...base.notes!, entries: {} } });
    const row = [...g.notice, ...g.hood][0];
    expect(row.note).toBeNull();
    expect(row.title.length).toBeGreaterThan(0);
  });
});
