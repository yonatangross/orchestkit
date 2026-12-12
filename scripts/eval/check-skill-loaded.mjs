#!/usr/bin/env node
// Did the skill under test actually load? Offline, makes no model call.
//
// `claude plugin eval` reports a delta even when the skill never loaded: a
// `tool_used: Skill` grader is left out of the score in a two-arm run. Seen on
// real data (2026-09-27: 0 of 17 with-arm runs fired, a +6 mean delta reported).
// So this reads the kept traces and, for a with-arm run of skill X, wants all of:
//   1. system/init lists the plugin, with no plugin_errors
//   2. a Skill tool_use for X (or <plugin>:X) in the main conversation
//   3. its tool_result is not an error
//   4. X's marker line in the injected body after that call: a text block of a
//      non-assistant message, or that call's own result. Assistant text and other
//      tools' results (a Read of SKILL.md) count for nothing.
//
// Usage: node scripts/eval/check-skill-loaded.mjs <results/<ts> dir> [--markers f]
//        node scripts/eval/check-skill-loaded.mjs --check-markers [--markers f]
// Exit:  0 every checked load is proven
//        3 harness red: a skill did not load, the baseline arm is contaminated, or
//          a marker is stale. The deltas of this run mean nothing.
//        4 not measured: a trace is missing or cut, a run errored, the run is
//          partial, or no case had a marked skill. Never a pass, never a zero.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { caseMeta, keptTrace } from "../lib/eval-case-meta.mjs";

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
  const c = e.message?.content;
  return typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
};
const flat = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text ?? "").join("\n") : "");
const bareName = (s) => String(s ?? "").replace(/^\//, "");
const isSkill = (called, x) => called === x || called === `${PLUGIN}:${x}`;

function readTrace(path) {
  if (!existsSync(path)) return { missing: "no trace" };
  const events = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { return { missing: "unreadable trace line" }; }
  }
  if (!events.length) return { missing: "empty trace" };
  const main = events.filter((e) => !e.parent_tool_use_id);
  const init = main.find((e) => e.type === "system" && e.subtype === "init");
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
  return { main, init, calls, tools, tokens };
}
function pluginFault(t) {
  if (!t.init) return "no init event";
  if (!(t.init.plugins ?? []).some((p) => p.name === PLUGIN)) return `${PLUGIN} not loaded at init`;
  if (t.init.plugin_errors?.length) return `plugin errors at init: ${t.init.plugin_errors.map((e) => e.message ?? e.type).join("; ")}`;
  return null;
}
/** null when skill x is proven loaded, else the first missing condition. */
function loadFault(t, x) {
  const mine = t.calls.filter((c) => isSkill(c.name, x));
  if (!mine.length) return `no Skill call for ${x}`;
  let why = "";
  for (const call of mine) {
    const after = t.main.slice(call.at + 1).filter((e) => e.type !== "assistant");
    const res = after.flatMap(blocks).find((b) => b.type === "tool_result" && b.tool_use_id === call.id);
    if (!res) { why = "Skill call has no result"; continue; }
    if (res.is_error) { why = "Skill call errored"; continue; }
    const injected = [flat(res.content), ...after.flatMap(blocks).filter((b) => b.type === "text").map((b) => b.text ?? "")];
    if (injected.some((s) => s.includes(SKILLS[x].marker))) return null;
    why = "skill body never reached the conversation (marker absent)";
  }
  return why;
}

// ---- verdicts
const outDir = argv[0];
if (!outDir || !existsSync(join(outDir, "run.json"))) { console.log(`NOT MEASURED: no run.json in ${outDir}`); process.exit(stale.length ? 3 : 4); }
const run = JSON.parse(readFileSync(join(outDir, "run.json"), "utf8"));
const red = [], unmeasured = [], notes = [], unchecked = new Set();
if (run.partial) unmeasured.push(`PARTIAL RUN: ${run.partialReason ?? "the run did not finish"}`);
const bySkill = new Map();
const stat = (x) => bySkill.get(x) ?? bySkill.set(x, { load: [0, 0], trig: [0, 0], cases: [], deltas: [], arm: { with: [], without: [] } }).get(x);

for (const c of run.cases ?? []) {
  const meta = caseMeta(join(ROOT, "evals"), c.name);
  const skill = Object.keys(SKILLS).find((s) => SKILLS[s].tags.includes(meta.skill));
  const canary = CANARIES.includes(c.name), negative = meta.kind === "negative";
  const read = (arm, where) => (c.arms?.[arm] ?? []).map((r, i) => {
    const t = readTrace(keptTrace(outDir, c.name, arm, i + 1));
    const missing = r.error ? `run errored: ${r.error}` : t.missing;
    if (missing) { unmeasured.push(`${c.name} ${arm} ${i + 1}: ${missing}`); return null; }
    if (skill && !negative) stat(skill).arm[arm].push(t);
    where(t, `${c.name} ${arm} ${i + 1}`);
    return r;
  });
  if (!(c.arms?.with ?? []).length) unmeasured.push(`${c.name}: the with arm never ran`);

  const withRuns = read("with", (t, id) => {
    const fault = pluginFault(t);
    if (negative) {
      if (fault) red.push(`${id}: ${fault}; a quiet negative proves nothing`);
      for (const call of t.calls) if (call.name.startsWith(`${PLUGIN}:`) || Object.keys(SKILLS).some((s) => isSkill(call.name, s))) notes.push(`FALSE TRIGGER ${id}: ${call.name}`);
      return;
    }
    if (!skill) { unchecked.add(c.name); if (fault) red.push(`${id}: ${fault}`); return; }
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
    if (t.init?.plugins?.some((p) => p.name === PLUGIN)) red.push(`CONTAMINATED ${id}: ${PLUGIN} loaded in the baseline`);
    for (const [s, { marker }] of Object.entries(SKILLS)) {
      if (t.main.some((e) => e.type !== "assistant" && blocks(e).some((b) => (b.text ?? flat(b.content)).includes(marker)))) red.push(`CONTAMINATED ${id}: body of ${s} in the baseline`);
    }
  });
  if (skill && !negative) {
    const s = stat(skill), measured = withRuns.filter(Boolean);
    if (measured.length) s.cases.push({ name: c.name, pass: measured.filter((r) => r.passed).length, n: measured.length });
    if (!meta.routing && typeof c.aggregates?.delta === "number") s.deltas.push(c.aggregates.delta);
  }
}
for (const [x, s] of bySkill) {
  if (s.trig[1] && !s.trig[0] && !s.load[0]) red.push(`NEVER LOADED ${x}: 0 of ${s.trig[1]} should-trigger runs`);
  if (s.deltas.length && s.deltas.every((d) => d === 0)) notes.push(`SUSPECT HARNESS ${x}: every delta is exactly 0`);
}
const proven = [...bySkill.values()].reduce((n, s) => n + s.load[0] + s.trig[0], 0);
if (!proven && !red.length) unmeasured.push("no case proved a skill load");
if (unchecked.size) notes.push(`UNCHECKED, no marker for the skill: ${[...unchecked].join(", ")}`);

const avg = (ts, k) => (ts.length ? Math.round(ts.reduce((n, t) => n + t[k], 0) / ts.length) : "n/a");
console.log("## Skill load check\n");
console.log("| Skill | Loaded | Triggered | Cases any trial passed | Cases all trials passed | Tool calls with / without | Tokens with / without |");
console.log("|---|---|---|---|---|---|---|");
for (const [x, s] of [...bySkill].sort()) {
  const any = s.cases.filter((c) => c.pass > 0).length, all = s.cases.filter((c) => c.pass === c.n).length;
  const frac = ([a, b]) => (b ? `${a}/${b}` : "n/a");
  console.log(`| ${x} | ${frac(s.load)} | ${frac(s.trig)} | ${any}/${s.cases.length} | ${all}/${s.cases.length} | ${avg(s.arm.with, "tools")} / ${avg(s.arm.without, "tools")} | ${avg(s.arm.with, "tokens")} / ${avg(s.arm.without, "tokens")} |`);
}
console.log("");
for (const m of red) console.log(`- ${m}`);
for (const m of unmeasured) console.log(`- NOT MEASURED ${m}`);
for (const m of notes) console.log(`- ${m}`);
const code = red.length || stale.length ? 3 : unmeasured.length ? 4 : 0;
console.log({ 0: `\nLOADED: ${proven} load(s) proven.`, 3: "\nHARNESS RED: do not read the deltas of this run.", 4: "\nNOT MEASURED: incomplete, no verdict." }[code]);
process.exit(code);
