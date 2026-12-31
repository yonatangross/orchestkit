import { describe, expect, it } from "vitest";
import { libraryTabHref, parseLibraryTab } from "@/lib/library-tab";

describe("library tab", () => {
  it("defaults to skills", () => {
    expect(parseLibraryTab(undefined)).toBe("skills");
    expect(parseLibraryTab("skills")).toBe("skills");
    expect(parseLibraryTab("nope")).toBe("skills");
  });

  it("accepts agents from the query string, and sends a removed tab to skills", () => {
    expect(parseLibraryTab("agents")).toBe("agents");
    expect(parseLibraryTab(["agents"])).toBe("agents");
    expect(parseLibraryTab("hooks")).toBe("skills");
  });

  it("keeps tab switches as real links", () => {
    expect(libraryTabHref("skills")).toBe("/#library");
    expect(libraryTabHref("agents")).toBe("/?lib=agents#library");
  });

  it("preserves a non-default host on the query string", () => {
    expect(libraryTabHref("skills", "cursor")).toBe("/?host=cursor#library");
    expect(libraryTabHref("agents", "cursor")).toBe(
      "/?host=cursor&lib=agents#library",
    );
  });
});
