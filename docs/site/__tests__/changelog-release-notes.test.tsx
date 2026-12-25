import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReleaseNotesView } from "@/components/changelog-release-notes";
import { ReleaseTimelineStrip } from "@/components/changelog-timeline-strip";
import { ImpactLegend } from "@/components/changelog-legend";
import { CHANGELOG_ENTRIES } from "@/lib/generated/changelog-data";
import { groupByImpact, releaseKind } from "@/lib/changelog-format";

const NOTES_DIR = join(__dirname, "..", "..", "..", "release-notes");
const entry = (v: string) => {
  const e = CHANGELOG_ENTRIES.find((x) => x.version === v);
  if (!e) throw new Error(`no changelog entry ${v}`);
  return e;
};

describe("release-notes data files", () => {
  const files = readdirSync(NOTES_DIR).filter((f) => /^v.+\.json$/.test(f));
  it("includes the reviewed examples as new releases are added", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(files).toEqual(
      expect.arrayContaining(["v10.25.4.json", "v10.25.5.json", "v11.0.0.json"]),
    );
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

describe("release kind and impact join", () => {
  it("classifies versions", () => {
    expect(releaseKind("11.0.0")).toBe("major");
    expect(releaseKind("10.26.0")).toBe("minor");
    expect(releaseKind("10.25.5")).toBe("patch");
  });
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

describe("approved visuals, numbered", () => {
  it("11.0.0 draws V1 hero, V2 bars, V3 flow, B breaking, S summary and four tiers", () => {
    const { container } = render(<ReleaseNotesView entry={entry("11.0.0")} />);
    expect(container.querySelector("[data-changelog-hero] svg")?.querySelectorAll("rect")).toHaveLength(119);
    expect(container.querySelector("[data-changelog-bars] svg")).not.toBeNull();
    expect(screen.getByText("? not measured")).toBeTruthy();
    expect(container.querySelector("[data-changelog-flow] svg")).not.toBeNull();
    expect(container.querySelector("[data-changelog-breaking]")?.textContent).toContain("2.1.336");
    expect(container.querySelectorAll("[data-changelog-summary] li")).toHaveLength(3);
    for (const t of ["notice", "compat", "hood"]) expect(container.querySelector(`[data-changelog-tier="${t}"]`)).not.toBeNull();
    // under the hood is collapsed and carries titles only
    const hood = container.querySelector('[data-changelog-tier="hood"] details');
    expect(hood?.hasAttribute("open")).toBe(false);
    expect(container.querySelectorAll('svg[role="img"]').length).toBe(5) // hero, flow, bars, and the two V5 before-after marks;
    for (const svg of container.querySelectorAll('svg[role="img"]')) {
      expect(svg.querySelector("title") ?? svg.getAttribute("aria-label")).toBeTruthy();
    }
  });
  it("a patch has no hero, no summary, no breaking block", () => {
    const { container } = render(<ReleaseNotesView entry={entry("10.25.5")} />);
    expect(container.querySelector("[data-changelog-hero]")).toBeNull();
    expect(container.querySelector("[data-changelog-summary]")).toBeNull();
    expect(container.querySelector("[data-changelog-breaking]")).toBeNull();
    expect(container.querySelector('svg[role="img"]')).not.toBeNull(); // V5 path mark
  });
  it("V6 timeline links each release and marks the current one", () => {
    // Derived from the newest entry, so the case holds on every release PR, not one version.
    const newest = CHANGELOG_ENTRIES[0].version;
    const [major, minor, patch] = newest.split(".").map(Number);
    const upcoming = `${major}.${minor}.${patch + 1}`;
    const { container } = render(<ReleaseTimelineStrip entries={CHANGELOG_ENTRIES.slice(0, 3)} upcoming={upcoming} />);
    expect(container.querySelectorAll("a")).toHaveLength(3);
    expect(container.querySelector('a[aria-current="true"]')?.textContent).toContain(newest);
    expect(container.textContent).toContain(upcoming);
    expect(container.textContent).toContain("not released");
  });
  it("V4 legend names four tiers with emoji and word", () => {
    const { container } = render(<ImpactLegend />);
    expect(container.textContent).toContain("🚨");
    expect(container.textContent).toContain("Under the hood");
    expect(container.querySelectorAll("li")).toHaveLength(4);
  });
});
