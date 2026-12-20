import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A count of skills, agents, hooks or commands typed into a demo goes stale.
// Read it from ORCHESTKIT_STATS or from the list the demo renders.
// The whole file is matched, so a counter split over several lines is caught.
const NOUN = "(skills|agents|hooks|commands)";
const CLAIM = new RegExp(
  [
    // "169 skills", "20 more commands"
    String.raw`\b\d{2,}\+?[ \t]+(?:(?:more|specialized|AI|automation|quality)[ \t]+)*${NOUN}\b`,
    // value={35} label="AI Agents", on one line or several
    String.raw`\bvalue\s*[:=]\s*[{"]*\d{2,}["}]*,?\s*label\s*[:=]\s*"(?:[A-Za-z]+ )?${NOUN}"`,
    // label="Skills" value={169}
    String.raw`\blabel\s*[:=]\s*"(?:[A-Za-z]+ )?${NOUN}",?\s*value\s*[:=]\s*[{"]*\d{2,}`,
  ].join("|"),
  "gi",
);

const claims = (text: string) =>
  [...text.matchAll(CLAIM)].map((m) => ({
    line: text.slice(0, m.index).split("\n").length,
    claim: m[0].replace(/\s+/g, " "),
  }));

// Dated records and sample data keep the numbers of their day.
const EXEMPT = [/release-notes/, /feedback-demo\.ts$/, /\.test\.tsx?$/];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !EXEMPT.some((x) => x.test(p)) ? [p] : [];
  });
}

describe("demo counts", () => {
  it("matches the forms it is meant to reject", () => {
    expect(claims("169 skills")).toHaveLength(1);
    expect(claims('{ value: "23", label: "commands" }')).toHaveLength(1);
    expect(claims("+ 20 more commands")).toHaveLength(1);
    expect(claims('value={35}\n        label="AI Agents"')).toHaveLength(1);
    expect(claims('label="Skills"\n        value={169}')).toHaveLength(1);
    expect(claims("{ORCHESTKIT_STATS.skills} skills")).toHaveLength(0);
    expect(claims('value={ORCHESTKIT_STATS.agents}\n label="AI Agents"')).toHaveLength(0);
  });

  it("no demo source types a count by hand", () => {
    const root = join(__dirname, "..");
    const hits = [join(root, "src"), join(root, "scripts")]
      .flatMap(sources)
      .flatMap((file) =>
        claims(readFileSync(file, "utf8")).map((c) => `${file}:${c.line}: ${c.claim}`),
      );
    expect(hits).toEqual([]);
  });
});
