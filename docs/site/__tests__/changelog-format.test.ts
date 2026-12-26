import { describe, expect, it } from "vitest";
import type { ChangelogEntry } from "@/lib/generated/changelog-data";
import {
  isProductChangelogItem,
  parseChangelogItem,
  pickWhatsNewPreview,
} from "@/lib/changelog-format";

describe("changelog format", () => {
  it("treats conventional plumbing prefixes as non-product", () => {
    expect(isProductChangelogItem("**build:** stamp manifests")).toBe(false);
    expect(isProductChangelogItem("**ci:** skip pattern")).toBe(false);
    expect(isProductChangelogItem("**skills:** relative paths")).toBe(true);
    expect(isProductChangelogItem("retire unused tables")).toBe(true);
  });

  it("unpacks a conventional-commit bullet into title and refs", () => {
    const parsed = parseChangelogItem(
      "**build:** stamp harness manifests from package.json, close [#2528](https://github.com/yonatangross/orchestkit/issues/2528) ([#3946](https://github.com/yonatangross/orchestkit/issues/3946)) ([4d4f547](https://github.com/yonatangross/orchestkit/commit/4d4f547a799ce2c77b38ac65940cb23dbb24f837))",
    );
    expect(parsed.scope).toBe("build");
    expect(parsed.title).toBe("stamp harness manifests from package.json");
    expect(parsed).not.toHaveProperty("rationale");
    expect(parsed.issues.map((r) => r.label)).toEqual(["#2528", "#3946"]);
    expect(parsed.shas[0]?.label).toBe("4d4f547");
  });

  it("drops a leading emoji", () => {
    expect(parseChangelogItem("**skills:** 🎯 relative paths").title).toBe("relative paths");
    expect(parseChangelogItem("⚠️ retire unused tables").title).toBe("retire unused tables");
  });

  it("keeps inline link labels and drops a trailing closes reference", () => {
    const ref = "[#404](https://github.com/yonatangross/orchestkit/issues/404)";
    expect(parseChangelogItem("clear the items from " + ref + " (" + ref + ")").title)
      .toBe("clear the items from #404");
    expect(parseChangelogItem("narrow docs (" + ref + "), closes " + ref).title).toBe("narrow docs");
  });

  it("removes citation groups and closing lists without discarding issue references", () => {
    const group = parseChangelogItem("record lineage ([#1](u), [#2](u))");
    expect(group.title).toBe("record lineage");
    expect(group.issues.map(ref => ref.label)).toEqual(["#1", "#2"]);
    const closing = parseChangelogItem("update docs, closes [#3](u) [#4](u)");
    expect(closing.title).toBe("update docs");
    expect(closing.issues.map(ref => ref.label)).toEqual(["#3", "#4"]);
  });

  it("handles long whitespace before a closing keyword or a near miss", { timeout: 2000 }, () => {
    const gap = " ".repeat(4096);
    expect(parseChangelogItem(`update docs,${gap}Closes`).title).toBe("update docs");
    expect(parseChangelogItem(`update docs${gap}closely`).title).toBe("update docs closely");
  });

  it("reads a long unclosed citation group without backtracking", () => {
    const line = "record lineage ([#1](u)" + " [#1](u)".repeat(200) + " x";
    expect(parseChangelogItem(line).issues).toHaveLength(201);
  });

  it("skips plumbing-only releases when picking What's new", () => {
    const entries: ChangelogEntry[] = [
      {
        version: "10.0.0-alpha.85",
        date: "2026-09-06",
        compareUrl: "",
        sections: [
          {
            type: "changed",
            heading: "Miscellaneous",
            items: ["**build:** stamp manifests"],
          },
        ],
      },
      {
        version: "10.0.0-alpha.83",
        date: "2026-09-06",
        compareUrl: "",
        sections: [
          {
            type: "changed",
            heading: "Code Refactoring",
            items: ["**skills:** relative paths"],
          },
          {
            type: "fixed",
            heading: "Bug Fixes",
            items: ["**ci:** fail absent input"],
          },
        ],
      },
    ];
    const preview = pickWhatsNewPreview(entries, 3);
    expect(preview?.entry.version).toBe("10.0.0-alpha.83");
    expect(preview?.items).toHaveLength(1);
    expect(preview?.items[0]?.item).toContain("relative paths");
  });
});
