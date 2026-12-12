/**
 * Skill and kind of a plugin-eval case, read from the tags in evals/<case>/prompt.md.
 * run.json does not carry tags, and the case number is not a grouping: 100 to 135
 * are routing cases for many skills, not more commit cases. The tag just before
 * `fire` or `negative` names the skill. Also the one place that knows where a kept
 * trace lives.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function caseMeta(evalsDir, name) {
  const p = join(evalsDir, name, "prompt.md");
  const fm = existsSync(p) ? /^---\n([\s\S]*?)\n---/.exec(readFileSync(p, "utf8"))?.[1] : null;
  const tags = (/^tags:\s*\[(.*)\]\s*$/m.exec(fm ?? "")?.[1] ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const at = tags.findIndex((t) => t === "fire" || t === "negative");
  if (at < 1) {
    // No case file (a run from another tree): the name is all there is.
    return { skill: "unknown", kind: /should-not-fire|-neg-|-control-/.test(name) ? "negative" : "fire", routing: false };
  }
  return { skill: tags[at - 1], kind: tags[at], routing: tags.some((t) => t.startsWith("routing")) };
}

/** Where run-plugin-eval.sh keeps the trace of one agent run (trial counts from 1). */
export function keptTrace(outDir, caseName, arm, trial) {
  return join(outDir, "traces", `${caseName.replace(/[^\w.-]/g, "_")}.${arm}.${trial}.jsonl`);
}
