import { describe, expect, it } from "vitest";
import { LIBRARY_COUNTS, LIBRARY_ITEMS } from "@/lib/generated/library-data";
import {
  libraryItemHref,
  libraryItemSearchText,
  parseKindParam,
  parseStationParam,
  rowMatches,
} from "@/lib/library-view";

describe("library-view", () => {
  it("gives every library item a unique href", () => {
    const hrefs = LIBRARY_ITEMS.map(libraryItemHref);
    expect(new Set(hrefs).size).toBe(LIBRARY_ITEMS.length);
    expect(LIBRARY_ITEMS.length).toBe(LIBRARY_COUNTS.items);
  });

  it.each(["seed", "Clerk", "okta emulator"])("a search for %s finds emulate-engineer", (query) => {
    const hits = LIBRARY_ITEMS.filter((item) =>
      rowMatches(
        { kind: item.kind, station: item.station, text: libraryItemSearchText(item) },
        { kind: "agent", station: null, query },
      ),
    ).map((item) => item.name);
    expect(hits).toContain("emulate-engineer");
  });

  it("ignores unknown station and kind params", () => {
    expect(parseStationParam("plan")).toBe("plan");
    expect(parseStationParam("nope")).toBeNull();
    expect(parseKindParam("agent")).toBe("agent");
    expect(parseKindParam("hook")).toBe("all");
    expect(parseKindParam("x")).toBe("all");
  });

  it("filters by kind, station and query together", () => {
    const row = { kind: "skill", station: "plan", text: "explore maps the codebase" };
    expect(rowMatches(row, { kind: "all", station: null, query: "" })).toBe(true);
    expect(rowMatches(row, { kind: "agent", station: null, query: "" })).toBe(false);
    expect(rowMatches(row, { kind: "skill", station: "build", query: "" })).toBe(false);
    expect(rowMatches(row, { kind: "all", station: "plan", query: " CODEBASE " })).toBe(true);
    expect(rowMatches(row, { kind: "all", station: null, query: "verify" })).toBe(false);
    const found = LIBRARY_ITEMS.find((i) => i.name === "implement" && i.kind === "skill");
    expect(found && libraryItemSearchText(found)).toContain("implement");
  });
});
