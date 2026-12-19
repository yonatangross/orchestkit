import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  THUMBNAILS_DIR,
  assertNoOrphans,
  orphans,
  registeredIds,
} from "../scripts/composition-ids.mjs";

describe("composition files", () => {
  it("leaves no thumbnail behind for a retired composition", () => {
    expect(orphans(THUMBNAILS_DIR, ".png")).toEqual([]);
  });

  it("maps videos only to registered compositions", () => {
    const script = readFileSync(join(__dirname, "../scripts/prepare-videos-for-upload.mjs"), "utf8");
    const block = script.slice(script.indexOf("const VIDEO_MAPPINGS"), script.indexOf("\n};"));
    const mapped = [...block.matchAll(/\.mp4":\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(mapped.length).toBeGreaterThan(0);
    expect(mapped.filter((id) => !registeredIds().includes(id))).toEqual([]);
  });

  it("fails on an orphan file", () => {
    const dir = mkdtempSync(join(tmpdir(), "thumbs-"));
    try {
      for (const f of ["Live.png", "Retired.png", "_placeholder.png"]) writeFileSync(join(dir, f), "");
      expect(orphans(dir, ".png", ["Live"])).toEqual(["Retired.png"]);
      expect(() => assertNoOrphans(dir, ".png", ["Live"])).toThrow("Retired.png");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a composition id it cannot read", () => {
    expect(() => registeredIds('<Composition id="A" />\n<Composition id={name} />')).toThrow();
  });
});
