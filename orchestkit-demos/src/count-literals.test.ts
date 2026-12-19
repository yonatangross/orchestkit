import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A count of skills, agents, hooks or commands typed into a demo goes stale.
// Read it from ORCHESTKIT_STATS or from the list the demo renders.
const CLAIM =
  /\b\d{2,}\+?\s+(more\s+|specialized\s+|AI\s+|automation\s+|quality\s+)*(skills|agents|hooks|commands)\b|value[:=]\s*[{"]*\d{2,}["}]*,?\s+label[:=]\s*"(skills|agents|hooks|commands)"/i;

// Dated records and sample data keep the numbers of their day.
const EXEMPT = [/release-notes/, /feedback-demo\.ts$/, /HooksAsyncDemo\.tsx$/, /\.test\.tsx?$/];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !EXEMPT.some((x) => x.test(p)) ? [p] : [];
  });
}

describe("demo counts", () => {
  it("matches the forms it is meant to reject", () => {
    expect(CLAIM.test("169 skills")).toBe(true);
    expect(CLAIM.test('{ value: "23", label: "commands" }')).toBe(true);
    expect(CLAIM.test("+ 20 more commands")).toBe(true);
    expect(CLAIM.test("{ORCHESTKIT_STATS.skills} skills")).toBe(false);
  });

  it("no demo source types a count by hand", () => {
    const root = join(__dirname, "..");
    const hits = [join(root, "src"), join(root, "scripts")].flatMap(sources).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (CLAIM.test(line) ? [`${file}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
