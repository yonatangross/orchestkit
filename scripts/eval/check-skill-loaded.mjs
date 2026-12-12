#!/usr/bin/env node
// Did the skill under test actually load? Offline, makes no model call.
// Detect broken or interrupted runs. Traces are trusted runner output.
//
// `claude plugin eval` reports a delta even when the skill never loaded: a
// `tool_used: Skill` grader is left out of the score in a two-arm run. Seen on
// real data (2026-09-27: 0 of 17 with-arm runs fired, a +6 mean delta reported).
// So this reads the kept traces and, for a with-arm run of skill X, wants all of:
//   1. system/init lists the plugin, with no plugin_errors
//   2. a Skill tool_use for X (or <plugin>:X) in the main conversation
//   3. its tool_result is not an error
//   4. X's marker line in a body tied to that call: in the call's own result, or in
//      the harness-written user message between that result and the next assistant
//      message that names X's own skill directory. If the message carries a source
//      tool id, it must be this call's. A user prompt, a system event, assistant
//      text and another tool's result (a Read of SKILL.md) count for nothing.
// Both body formats must name the skill directory under the init plugin path.
// The baseline arm must be a readable session without the plugin. Both arms
// must have equal trial counts and a nonempty main assistant answer per trial.
//
// Output is fixed codes plus tracked case and skill names. Nothing a trace, a
// plugin or the runner wrote is ever printed: the report is public in CI.
//
// Usage: node scripts/eval/check-skill-loaded.mjs <results/<ts> dir> [--markers f]
//        node scripts/eval/check-skill-loaded.mjs --check-markers [--markers f]
// Exit:  0 every checked load is proven
//        3 harness red: a skill did not load, the baseline arm is contaminated, or
//          a marker is stale. The deltas of this run mean nothing.
//        4 not measured: a trace is missing or cut, a run errored, the run is
//          partial, or no case had a marked skill. Never a pass, never a zero.
//        5 loads are proven, but a skill never fired in its should-trigger set
// scripts/summarise-eval-run.mjs runs this first and prints no score on 3 or 4.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { caseMeta, keptTrace } from "../lib/eval-case-meta.mjs";

// Anything unforeseen is "not measured", and its message may quote a trace.
process.on("uncaughtException", () => { console.log("NOT MEASURED: internal-error"); process.exit(4); });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const mi = argv.indexOf("--markers");
const MARKER_FILE = mi >= 0 ? argv.splice(mi, 2)[1] : join(ROOT, "scripts/eval/skill-load-markers.json");
const { plugin: PLUGIN, canaries: CANARIES, skills: SKILLS } = JSON.parse(readFileSync(MARKER_FILE, "utf8"));

// ---- markers: exactly one source, and it is the body of that skill
function files(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "results", "dist", "__pycache__"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (e.isFile() && e.name !== "skill-load-markers.json") out.push(p);
  }
  return out;
}
function staleMarkers() {
  const texts = ["src", "evals", "manifests", "scripts"].map((d) => join(ROOT, d)).filter(existsSync)
    .flatMap((d) => files(d)).map((p) => [relative(ROOT, p), readFileSync(p, "utf8")]);
  const bad = [];
  for (const [skill, { marker }] of Object.entries(SKILLS)) {
    const own = `src/skills/${skill}/SKILL.md`;
    const hits = texts.filter(([, t]) => t.includes(marker));
    const inBody = hits.length === 1 && hits[0][0] === own && hits[0][1].replace(/^---\n[\s\S]*?\n---/, "").includes(marker);
    if (!inBody) bad.push(`${skill}: want one source, the body of ${own}; found ${hits.length} (${hits.slice(0, 3).map(([p]) => p).join(", ")})`);
  }
  return bad;
}
const stale = staleMarkers();
for (const s of stale) console.log(`STALE MARKER ${s}`);
if (argv[0] === "--check-markers") {
  if (!stale.length) console.log(`markers ok: ${Object.keys(SKILLS).length}`);
  process.exit(stale.length ? 3 : 0);
}

// ---- traces
const blocks = (e) => {
  const c = e?.message?.content;
  return typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c.filter((b) => b && typeof b === "object") : [];
};
const flat = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("\n") : "");
const bareName = (s) => String(s ?? "").replace(/^\//, "");
const isSkill = (called, x) => called === x || called === `${PLUGIN}:${x}`;
const isEvent = (e) => e && typeof e === "object" && !Array.isArray(e) && typeof e.type === "string";

function readTrace(path) {
  if (!existsSync(path)) return { missing: "trace-missing" };
  let text;
  try { text = readFileSync(path, "utf8"); } catch { return { missing: "trace-unreadable" }; }
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { return { missing: "trace-malformed" }; }
    if (!isEvent(e)) return { missing: "trace-malformed" };
    events.push(e);
  }
  const main = events.filter((e) => !e.parent_tool_use_id);
  const answer = main.findLast((e) => e.type === "assistant");
  if (blocks(answer).some((b) => b.type === "tool_use")) return { missing: "trace-no-assistant" };
  if (!blocks(answer).some((b) => b.type === "text" && typeof b.text === "string" && b.text.trim())) return { missing: "trace-no-assistant" };
  const init = main.find((e) => e.type === "system" && e.subtype === "init");
  const formatFault = !init ? "trace-no-init" : !Array.isArray(init.plugins) ? "trace-no-plugin-list" : null;
  const calls = [];
  main.forEach((e, at) => {
    if (e.type === "assistant") for (const b of blocks(e)) if (b.type === "tool_use" && b.name === "Skill") calls.push({ id: b.id, at, name: bareName(b.input?.skill) });
  });
  // One API message can span several events that repeat its usage: count it once.
  const usage = new Map();
  let tools = 0;
  for (const e of events) if (e.type === "assistant") {
    if (e.message?.usage) usage.set(e.message.id ?? e, e.message.usage);
    tools += blocks(e).filter((b) => b.type === "tool_use").length;
  }
  const tokens = [...usage.values()].reduce((n, u) => n + (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), 0);
  return { main, init, formatFault, calls, tools, tokens };
}
const hasPlugin = (t) => (Array.isArray(t.init?.plugins) ? t.init.plugins : []).some((p) => p?.name === PLUGIN);
function pluginFault(t) {
  if (t.formatFault) return t.formatFault;
  if (!hasPlugin(t)) return `plugin-absent ${PLUGIN}`;
  return t.init.plugin_errors?.length ? "plugin-errors" : null;
}
/** Did the harness inject this skill's body for this call? */
function hasTiedBody(t, call, resultAt, res, x) {
  const root = t.init.plugins.find((p) => p?.name === PLUGIN)?.path;
  if (typeof root !== "string" || !isAbsolute(root)) return false;
  const expected = resolve(root, "skills", x);
  const matches = (text) => {
    const dir = /^Base directory for this skill: (.+)$/.exec(text.split("\n", 1)[0])?.[1].trim();
    return dir && isAbsolute(dir) && resolve(dir) === expected && text.includes(SKILLS[x].marker);
  };
  if (matches(flat(res.content))) return true;
  // The runner can emit the body separately after a short launching result.
  let needsSource = false;
  for (const e of t.main.slice(resultAt + 1)) {
    if (e.type === "assistant") break;
    if (blocks(e).some((b) => b.type === "tool_result")) {
      needsSource = true;
      continue;
    }
    if (e.type !== "user" || !(e.isSynthetic === true || e.isMeta === true)) continue;
    const source = e.sourceToolUseID ?? e.source_tool_use_id;
    if ((needsSource || source !== undefined) && source !== call.id) continue;
    const text = blocks(e).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
    if (matches(text)) return true;
  }
  return false;
}
/** null when skill x is proven loaded, else the code of the first missing condition. */
function loadFault(t, x) {
  let why = "skill-not-called";
  for (const call of t.calls.filter((c) => isSkill(c.name, x))) {
    if (typeof call.id !== "string" || !call.id.trim()) { why = "call-no-id"; continue; }
    const isResult = (b) => b.type === "tool_result" && b.tool_use_id === call.id;
    const at = t.main.findIndex((e, i) => i > call.at && e.type === "user" && blocks(e).some(isResult));
    if (at < 0) { why = "call-no-result"; continue; }
    const res = blocks(t.main[at]).find(isResult);
    if (res.is_error) { why = "call-errored"; continue; }
    if (hasTiedBody(t, call, at, res, x)) return null;
    why = "body-not-tied";
  }
  return why;
}

// ---- verdicts
const notMeasured = (code) => { console.log(`NOT MEASURED: ${code}`); process.exit(stale.length ? 3 : 4); };
const outDir = argv[0];
if (!outDir || !existsSync(join(outDir, "run.json"))) notMeasured("run-json-missing");
let run;
try { run = JSON.parse(readFileSync(join(outDir, "run.json"), "utf8")); } catch { notMeasured("run-json-unreadable"); }
if (!Array.isArray(run?.cases)) notMeasured("run-json-no-cases");

const red = [], unmeasured = [], notes = [], never = [], unchecked = new Set();
if (run.partial) unmeasured.push("run-partial");
const wantBaseline = run.suite?.ablation !== "none";
const bySkill = new Map();
const stat = (x) => bySkill.get(x) ?? bySkill.set(x, { load: [0, 0], trig: [0, 0], cases: [], deltas: [], arm: { with: [], without: [] } }).get(x);

run.cases.forEach((c, ci) => {
  const tracked = /^[\w.-]+$/.test(String(c?.name)) && existsSync(join(ROOT, "evals", c.name, "prompt.md"));
  const label = tracked ? c.name : `untracked-case-${ci + 1}`;
  const meta = caseMeta(join(ROOT, "evals"), tracked ? c.name : label);
  const skill = Object.keys(SKILLS).find((s) => SKILLS[s].tags.includes(meta.skill));
  const canary = CANARIES.includes(label), negative = meta.kind === "negative";
  const arms = { with: c.arms?.with ?? [], without: c.arms?.without ?? [] };
  const read = (arm, visit) => arms[arm].map((r, i) => {
    const id = `${label} ${arm} ${i + 1}`;
    const t = r?.error ? { missing: "run-errored" } : readTrace(keptTrace(outDir, String(c.name), arm, i + 1));
    if (t.missing) { unmeasured.push(`${id}: ${t.missing}`); return null; }
    if (skill && !negative) stat(skill).arm[arm].push(t);
    visit(t, id);
    return r;
  });
  if (!arms.with.length) unmeasured.push(`${label} with: arm-missing`);
  if (wantBaseline && !arms.without.length) unmeasured.push(`${label} without: arm-missing`);
  else if (wantBaseline && arms.without.length < arms.with.length) unmeasured.push(`${label} without: arm-short`);
  else if (wantBaseline && arms.without.length > arms.with.length) unmeasured.push(`${label} without: arm-long`);

  const withRuns = read("with", (t, id) => {
    const fault = pluginFault(t);
    if (negative) {
      if (fault) red.push(`NOT LOADED ${id}: ${fault}`);
      for (const call of t.calls) {
        const hit = Object.keys(SKILLS).find((s) => isSkill(call.name, s));
        if (hit || call.name.startsWith(`${PLUGIN}:`)) notes.push(`FALSE TRIGGER ${id}: ${hit ?? "unmarked-skill"}`);
      }
      return;
    }
    if (!skill) { unchecked.add(label); if (fault) red.push(`NOT LOADED ${id}: ${fault}`); return; }
    const s = stat(skill);
    // A routing case asks whether the skill fires: no call is a miss, a rate.
    const miss = meta.routing && !fault && !t.calls.some((x) => isSkill(x.name, skill));
    const why = miss ? null : fault ?? loadFault(t, skill);
    const tally = meta.routing ? s.trig : s.load;
    tally[1]++;
    if (why) red.push(`${canary ? "HARNESS RED" : "NOT LOADED"} ${id}: ${why}`);
    else if (!miss) tally[0]++;
  });
  read("without", (t, id) => {
    if (t.formatFault) { unmeasured.push(`${id}: ${t.formatFault}`); return; }
    if (hasPlugin(t)) red.push(`CONTAMINATED ${id}: plugin-in-baseline`);
    for (const [s, { marker }] of Object.entries(SKILLS)) {
      if (t.main.some((e) => e.type !== "assistant" && blocks(e).some((b) => String(b.text ?? flat(b.content)).includes(marker)))) red.push(`CONTAMINATED ${id}: body-in-baseline ${s}`);
    }
  });
  if (skill && !negative) {
    const s = stat(skill), measured = withRuns.filter(Boolean);
    if (measured.length) s.cases.push({ pass: measured.filter((r) => r.passed).length, n: measured.length });
    if (!meta.routing && typeof c.aggregates?.delta === "number") s.deltas.push(c.aggregates.delta);
  }
});
// Each kind stands alone: a proven canary says nothing about routing. With a proven
// load the harness works, so never firing is a finding about the skill (5); with
// none, it cannot be told from a skill that is not there (3).
for (const [x, s] of bySkill) {
  if (s.trig[1] && !s.trig[0]) (s.load[0] ? never : red).push(`${s.load[0] ? "NEVER TRIGGERED" : "NEVER LOADED"} ${x}: 0/${s.trig[1]} should-trigger runs`);
  if (s.deltas.length && s.deltas.every((d) => d === 0)) notes.push(`SUSPECT HARNESS ${x}: every delta is exactly 0`);
}
const proven = [...bySkill.values()].reduce((n, s) => n + s.load[0] + s.trig[0], 0);
if (!proven && !red.length) unmeasured.push("no-load-proven");
if (unchecked.size) notes.push(`UNCHECKED, no marker for the skill: ${[...unchecked].join(", ")}`);

const avg = (ts, k) => (ts.length ? Math.round(ts.reduce((n, t) => n + t[k], 0) / ts.length) : "n/a");
console.log("## Skill load check\n");
const showCases = !red.length && !stale.length && !unmeasured.length;
const outcomeHeader = showCases ? " Cases any trial passed | Cases all trials passed |" : "";
console.log(`| Skill | Loaded | Triggered |${outcomeHeader} Tool calls with / without | Tokens with / without |`);
console.log(showCases ? "|---|---|---|---|---|---|---|" : "|---|---|---|---|---|");
for (const [x, s] of [...bySkill].sort()) {
  const any = s.cases.filter((c) => c.pass > 0).length, all = s.cases.filter((c) => c.pass === c.n).length;
  const frac = ([a, b]) => (b ? `${a}/${b}` : "n/a");
  const outcomes = showCases ? ` ${any}/${s.cases.length} | ${all}/${s.cases.length} |` : "";
  console.log(`| ${x} | ${frac(s.load)} | ${frac(s.trig)} |${outcomes} ${avg(s.arm.with, "tools")} / ${avg(s.arm.without, "tools")} | ${avg(s.arm.with, "tokens")} / ${avg(s.arm.without, "tokens")} |`);
}
console.log("");
for (const m of [...red, ...never]) console.log(`- ${m}`);
for (const m of unmeasured) console.log(`- NOT MEASURED ${m}`);
for (const m of notes) console.log(`- ${m}`);
const code = red.length || stale.length ? 3 : unmeasured.length ? 4 : never.length ? 5 : 0;
console.log({
  0: `\nLOADED: ${proven} load(s) proven.`,
  3: "\nHARNESS RED: do not read the deltas of this run.",
  4: "\nNOT MEASURED: incomplete, no verdict.",
  5: `\nNEVER TRIGGERED: ${never.length} skill(s) load when named and never fire on their own.`,
}[code]);
process.exit(code);
