import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  THUMBNAILS_DIR,
  assertNoOrphans,
  brokenEntries,
  galleryIds,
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

  it("backs every gallery entry with a composition and a thumbnail", () => {
    expect(brokenEntries()).toEqual([]);
  });

  it("ships the gallery data the generator lists", () => {
    const data = readFileSync(join(__dirname, "../../docs/site/lib/generated/compositions-data.ts"), "utf8");
    const shipped = [...data.matchAll(/"id":\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(shipped).toEqual(galleryIds());
  });

  it("reports an entry whose thumbnail or composition is gone", () => {
    const dir = mkdtempSync(join(tmpdir(), "gallery-"));
    try {
      writeFileSync(join(dir, "Live.png"), "");
      writeFileSync(join(dir, "Unregistered.png"), "");
      const entries = ["Live", "NoThumb", "Unregistered"];
      expect(brokenEntries(entries, dir, ["Live", "NoThumb"])).toEqual(["NoThumb", "Unregistered"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a composition id it cannot read", () => {
    expect(() => registeredIds('<Composition id="A" />\n<Composition id={name} />')).toThrow();
  });

  // The real script in a throwaway tree, with a fake npx standing in for Remotion.
  function runGenerator(rendered: string[]) {
    const root = mkdtempSync(join(tmpdir(), "gen-"));
    const demos = join(root, "orchestkit-demos");
    const thumbs = join(root, "docs/site/public/thumbnails");
    for (const d of [join(demos, "scripts"), join(demos, "src"), join(root, "scripts"), thumbs, join(root, "bin")]) {
      mkdirSync(d, { recursive: true });
    }
    for (const f of ["generate-thumbnails.sh", "composition-ids.mjs"]) {
      copyFileSync(join(__dirname, "../scripts", f), join(demos, "scripts", f));
    }
    writeFileSync(join(demos, "src/Root.tsx"), '<Composition id="Kept" />\n<Composition id="Gone" />\n');
    writeFileSync(
      join(root, "scripts/generate-docs-data.js"),
      'const compositions = [\n    { id: "Kept" },\n    { id: "Gone" },\n  ];\n',
    );
    writeFileSync(join(thumbs, "Kept.png"), "old");
    writeFileSync(
      join(root, "bin/npx"),
      `#!/bin/bash
if [[ "$2" == compositions ]]; then
  printf 'Kept 30 1920x1080\\nGone 30 1920x1080\\n'
elif [[ " $RENDERS " == *" $3 "* ]]; then
  echo new > "$4"
else
  exit 1
fi
`,
    );
    chmodSync(join(root, "bin/npx"), 0o755);
    const run = spawnSync("bash", [join(demos, "scripts/generate-thumbnails.sh"), "--force"], {
      env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, RENDERS: rendered.join(" ") },
      encoding: "utf8",
    });
    const recreated = existsSync(join(thumbs, "Gone.png"));
    rmSync(root, { recursive: true, force: true });
    return { status: run.status, output: run.stdout + run.stderr, recreated };
  }

  it("re-renders a deleted thumbnail instead of refusing to start", () => {
    const run = runGenerator(["Kept", "Gone"]);
    expect(run.output).not.toContain("ERROR");
    expect(run.status).toBe(0);
    expect(run.recreated).toBe(true);
  });

  it("still fails when the render leaves a gallery thumbnail missing", () => {
    const run = runGenerator(["Kept"]);
    expect(run.status).toBe(1);
    expect(run.output).toContain("Gone");
  });
});
