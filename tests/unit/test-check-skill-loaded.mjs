#!/usr/bin/env node
// The eval harness must go red when a skill did not load. Offline: every trace is
// synthetic, `claude` is a stub, no model is called.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CHECK = join(REPO, "scripts/eval/check-skill-loaded.mjs");
const SUMMARISE = join(REPO, "scripts/summarise-eval-run.mjs");
const MARKERS = JSON.parse(readFileSync(join(REPO, "scripts/eval/skill-load-markers.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "skill-loaded-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

let passed = 0;
const ok = (name) => { passed++; console.log(`  ok  ${name}`); };
const marker = (skill) => MARKERS.skills[skill].marker;

// --- synthetic trace, shaped like a real Skill load: the tool_result only says
// "Launching skill", and the body arrives in a separate non-assistant message.
const init = (o = {}) => ({ type: "system", subtype: "init", plugins: [{ name: "ork", path: "/p/ork" }], ...o });
const usage = { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 5 };
const say = (text) => ({ type: "assistant", message: { id: "m-say", content: [{ type: "text", text }], usage } });
const call = (skill, id = "t1") => ({ type: "assistant", message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Skill", input: { skill } }], usage } });
const result = (id = "t1", o = {}) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "Launching skill", ...o }] } });
const bodyText = (skill) => `Base directory for this skill: /p/ork/skills/${skill}\n\n${marker(skill)}\n\nmore`;
const body = (skill, o = {}) => ({ type: "user", isSynthetic: true, message: { content: [{ type: "text", text: bodyText(skill) }] }, ...o });
const loaded = (skill) => [init(), call(`ork:${skill}`), result(), body(skill), say("done")];
const bare = [init({ plugins: [] }), say("answer")];

let n = 0;
// cases: { name: { with: [trace|null|{trace,error}], without: [...] } }
function outDir(cases, top = {}) {
  const dir = join(work, `run-${n++}`);
  mkdirSync(join(dir, "traces"), { recursive: true });
  const run = { partial: false, claudeVersion: "test", durationSeconds: 1, costUsd: 0, suite: { ablation: "with-without" }, aggregates: { meanDelta: 0 }, cases: [], ...top };
  for (const [name, arms] of Object.entries(cases)) {
    const c = { name, arms: {}, aggregates: { score: 1, scoreWithout: 0.5, delta: arms.delta ?? 0.5 } };
    for (const arm of ["with", "without"]) {
      c.arms[arm] = (arms[arm] ?? []).map((t, i) => {
        const trace = Array.isArray(t) ? t : t?.trace;
        if (t === "DIR") mkdirSync(join(dir, "traces", `${name}.${arm}.${i + 1}.jsonl`));
        if (trace) writeFileSync(join(dir, "traces", `${name}.${arm}.${i + 1}.jsonl`), trace.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n");
        return { passed: true, turns: 1, costUsd: 0.1, judgeCostUsd: 0, error: t?.error ?? null, graders: [] };
      });
    }
    run.cases.push(c);
  }
  writeFileSync(join(dir, "run.json"), JSON.stringify(run));
  return dir;
}
const check = (dir, ...args) => {
  const r = spawnSync("node", [CHECK, dir, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
};
const expect = (name, cases, code, re, top) => {
  const r = check(outDir(cases, top));
  assert.equal(r.code, code, `${name}: exit ${r.code}, wanted ${code}\n${r.out}`);
  if (re) assert.match(r.out, re, name);
  ok(name);
};

const CANARY = "10-commit-message-from-diff"; // prompt names the commit skill
const QUALITY = "30-glyph-status-render";
const ROUTE = "104-route-glyph";
const NEG = "128-tune-neg-commit";
const x3 = (t) => [t, t, t];
const WITH_ONLY = { suite: { ablation: "none" } };
const good = { with: x3(loaded("commit")), without: x3(bare) };

console.log("check-skill-loaded");
// Broken or incomplete traces must withhold every case outcome.
{
  const run = (withTrace, without = [bare]) => check(outDir({ [CANARY]: { with: [withTrace], without } }));
  const callStart = [init(), call("ork:commit")];
  const wrong = bodyText("commit").replace("/p/ork", "/elsewhere");
  const mixed = body("commit");
  mixed.message.content.push(...result("other").message.content);
  const clean = loaded("commit");
  const announcement = say("I will load it");
  announcement.message.content.push(...call("ork:commit").message.content);
  const interleaved = [...callStart, result(), result("other")];
  const blank = { type: "assistant", message: { content: [] } };
  const nested = { ...say("nested"), parent_tool_use_id: "other" };
  const failures = [];
  for (const [name, trial, code] of [
    ["different plugin", run([...callStart, result(), body("commit", { message: { content: wrong } }), say("done")]), 3],
    ["wrong inline directory", run([...callStart, result("t1", { content: wrong }), say("done")]), 3],
    ["inline body", run([...callStart, result("t1", { content: bodyText("commit") }), say("done")]), 0],
    ["unrelated result in body", run([...callStart, result(), mixed, say("done")]), 3],
    ["missing call ID", run([init(), call("ork:commit", ""), result(""), body("commit"), say("done")]), 3],
    ["empty baseline", run(clean, [[bare[0], blank]]), 4],
    ["nested baseline", run(clean, [[bare[0], nested]]), 4],
    ["blank baseline", run(clean, [[bare[0], say("  ")]]), 4],
    ["empty with arm", run([init(), blank]), 4],
    ["cut after tool call", run(clean.slice(0, -1)), 4],
    ["cut mixed event", run([init(), announcement, result(), body("commit")]), 4],
    ["cut mixed baseline", run(clean, [[bare[0], announcement]]), 4],
    ["explicit parallel body", run([...interleaved, body("commit", { sourceToolUseID: "t1" }), say("done")]), 0],
    ["untied parallel body", run([...interleaved, body("commit"), say("done")]), 3],
    ["other parallel body", run([...interleaved, body("commit", { sourceToolUseID: "other" }), say("done")]), 3],
    ["extra baseline", run(clean, [bare, bare]), 4],
    ["missing baseline", run(clean, []), 4],
    ["missing skill", run([init(), say("done")]), 3],
  ]) {
    const scores = /Cases any trial passed|Cases all trials passed/.test(trial.out);
    const row = trial.out.split("\n").find((line) => line.startsWith("| commit |"));
    const columns = row ? row.split("|").length - 2 : 0;
    if (trial.code !== code || scores !== (code === 0) || (row && columns !== (scores ? 7 : 5))) failures.push(name);
    else ok(name);
  }
  assert.deepEqual(failures, []);
}
// green path
expect("intact canary passes", { [CANARY]: good }, 0, /LOADED/);
for (const s of Object.keys(MARKERS.skills)) {
  const route = { "review-pr": "100-route-review-pr", auto: "101-route-auto", glyph: ROUTE, commit: "105-route-commit", brainstorm: "107-route-brainstorm" }[s];
  expect(`${s} load is recognised`, { [route]: { with: [loaded(s)] } }, 0, /LOADED/, WITH_ONLY);
}
// the canary: the skill is removed from the plugin
const removed = [init(), call("ork:commit"), result("t1", { is_error: true, content: "<tool_use_error>Unknown skill: ork:commit</tool_use_error>" }), say("done")];
expect("canary with the skill removed (call errors)", { [CANARY]: { with: x3(removed), without: x3(bare) } }, 3, /HARNESS RED/);
expect("canary with the skill removed (never called)", { [CANARY]: { with: x3([init(), say("feat: x")]), without: x3(bare) } }, 3, /HARNESS RED/);
expect("one bad canary trial in three is enough", { [CANARY]: { with: [loaded("commit"), loaded("commit"), removed], without: x3(bare) } }, 3, /HARNESS RED/);
// each condition alone
const bad = {
  "init missing": loaded("glyph").slice(1),
  "ork not in plugins": [init({ plugins: [{ name: "other", path: "/o" }] }), ...loaded("glyph").slice(1)],
  "plugin load errors": [init({ plugin_errors: [{ plugin: "ork", type: "x", message: "boom" }] }), ...loaded("glyph").slice(1)],
  "a different skill called": [init(), call("ork:commit"), result(), body("glyph")],
  "no tool_result": [init(), call("ork:glyph"), body("glyph")],
  "Skill call errored": [init(), call("ork:glyph"), result("t1", { is_error: true }), body("glyph")],
  "marker absent": [init(), call("ork:glyph"), result(), say("done")],
  "marker only in assistant text": [init(), call("ork:glyph"), result(), say(marker("glyph"))],
  "marker only in another tool's result": [init(), call("ork:glyph"), result(), result("t9", { content: marker("glyph") })],
  "marker only before the call": [init(), body("glyph"), call("ork:glyph"), result()],
  "load happened in a subagent": [init(), ...loaded("glyph").slice(1).map((e) => ({ ...e, parent_tool_use_id: "agent1" }))],
};
for (const [name, t] of Object.entries(bad)) expect(`quality case: ${name}`, { [QUALITY]: { with: [[...t, say("done")]], without: [bare] } }, 3, /NOT LOADED/);
// triggers and negatives are rates, not harness faults
expect("one trigger miss is a rate", { [ROUTE]: { with: [loaded("glyph"), [init(), say("x")], loaded("glyph")] } }, 0, /2\/3/, WITH_ONLY);
expect("a skill that never loaded is red", { [ROUTE]: { with: x3([init(), say("x")]) } }, 3, /NEVER LOADED/, WITH_ONLY);
expect("a quiet negative passes", { [CANARY]: good, [NEG]: { with: [[init(), say("x")]], without: [bare] } }, 0);
expect("a false trigger is reported", { [CANARY]: good, [NEG]: { with: [loaded("commit")], without: [bare] } }, 0, /FALSE TRIGGER/);
expect("a negative proves nothing when ork is absent", { [CANARY]: good, [NEG]: { with: [bare], without: [bare] } }, 3, /ork/);
// baseline contamination
expect("marker in the without arm", { [CANARY]: { with: x3(loaded("commit")), without: [bare, bare, [...bare, body("commit")]] } }, 3, /CONTAMINAT/);

// --- Codex round 1 on 3d3e12e4: ways the check was fooled
const called = [init(), call("ork:glyph"), result()];
const prompt = (text, o = {}) => ({ type: "user", message: { content: [{ type: "text", text }] }, ...o });
const forged = {
  "a later user prompt quotes the marker": [...called, say("done"), prompt(marker("glyph"))],
  "a user prompt right after the result": [...called, prompt(bodyText("glyph")), say("done")],
  "a later system plugin listing holds the marker": [...called, { type: "system", subtype: "plugins", message: { content: marker("glyph") } }, say("done")],
  "a system event inside the window": [...called, { type: "system", subtype: "x", isSynthetic: true, message: { content: bodyText("glyph") } }, say("done")],
  "a synthetic message after the next assistant turn": [...called, say("done"), body("glyph")],
  "the body of another skill's directory": [...called, body("glyph", { message: { content: bodyText("glyph").replace("skills/glyph", "skills/commit") } }), say("done")],
  "a body tied to another call id": [...called, body("glyph", { sourceToolUseID: "t-other" }), say("done")],
};
for (const [name, t] of Object.entries(forged)) expect(`M1 ${name}`, { [QUALITY]: { with: [t], without: [bare] } }, 3, /body-not-tied/);
expect("M1 a body tied by its source id passes", { [QUALITY]: { with: [[...called, body("glyph", { isSynthetic: undefined, isMeta: true, sourceToolUseID: "t1" }), say("done")]], without: [bare] } }, 0, /LOADED/);

const base = (t) => ({ [QUALITY]: { with: [loaded("glyph")], without: t } });
expect("M2 baseline in an unknown format", base([[{ kind: "x" }, { kind: "y" }]]), 4, /NOT MEASURED/);
expect("M2 baseline without init", base([[say("answer")]]), 4, /trace-no-init/);
expect("M2 baseline init without a plugin list", base([[init({ plugins: undefined }), say("x")]]), 4, /trace-no-plugin-list/);
expect("M2 baseline with no answer", base([[init({ plugins: [] })]]), 4, /trace-no-assistant/);
expect("M2 baseline arm absent", base([]), 4, /arm-missing/);
expect("M2 baseline arm shorter than the with arm", { [QUALITY]: { with: x3(loaded("glyph")), without: [bare] } }, 4, /arm-short/);
expect("M2 unreadable trace, with arm", { [QUALITY]: { with: ["DIR"], without: [bare] } }, 4, /trace-unreadable/);
expect("M2 unreadable trace, baseline", base(["DIR"]), 4, /trace-unreadable/);
expect("M2 a line that is not an event", base([["null", JSON.stringify(init({ plugins: [] }))]]), 4, /trace-malformed/);
{
  const dir = outDir({ [CANARY]: good }); writeFileSync(join(dir, "run.json"), "{ SECRET-RUN");
  const r = check(dir); assert.equal(r.code, 4, r.out); assert.doesNotMatch(r.out, /SECRET-RUN/); ok("M2 unreadable run.json exits 4 and quotes nothing");
}

// M4: nothing written by a trace, a plugin or the runner reaches the output
{
  const S = "PRIVATE-7f3a";
  const plants = {
    "plugin error": [[init({ plugin_errors: [{ plugin: S, type: S, message: S }] }), ...loaded("glyph").slice(1)], 3],
    "called skill name": [[init(), call(`ork:${S}`), result(), say(S)], 3],
    "tool error": [[init(), call("ork:glyph"), result("t1", { is_error: true, content: S }), say("done")], 3],
    "run error": [{ trace: loaded("glyph"), error: S }, 4],
    "malformed line": [[...loaded("glyph"), `{"a": ${S}`], 4],
  };
  for (const [name, [t, code]] of Object.entries(plants)) {
    const r = check(outDir({ [QUALITY]: { with: [t], without: [bare] } }, { partialReason: S }));
    assert.equal(r.code, code, `${name}\n${r.out}`); assert.doesNotMatch(r.out, new RegExp(S), name); ok(`M4 no leak: ${name}`);
  }
  const f = check(outDir({ [CANARY]: good, [NEG]: { with: [[init(), call(`ork:${S}`), result(), say("x")]], without: [bare] }, [`${S}-case`]: { with: [[init(), say("x")]], without: [bare] } }, { partial: true, partialReason: S }));
  assert.doesNotMatch(f.out, new RegExp(S)); ok("M4 no leak: false trigger name, unknown case name, partial reason");
}

// M5: one good canary must not hide a skill that never triggers
{
  const seven = Object.fromEntries(["105-route-commit", "118-tune-commit-train-1", "119-tune-commit-train-2", "120-tune-commit-heldout-1", "121-tune-commit-heldout-2", "132-tune2-commit-heldout-1", "133-tune2-commit-heldout-2"].map((x) => [x, { with: [[init(), say("x")]], without: [bare] }]));
  expect("M5 canary loads, 0 of 7 routing cases trigger", { [CANARY]: good, ...seven }, 5, /NEVER TRIGGERED commit: 0\/7/);
  expect("M5 another skill's load does not stand in", { [CANARY]: good, [ROUTE]: { with: [[init(), say("x")]], without: [bare] } }, 3, /NEVER LOADED glyph/);
}
expect("ork loaded in the without arm", { [CANARY]: { with: x3(loaded("commit")), without: x3([init(), say("x")]) } }, 3, /CONTAMINAT/);
// not measured is never a zero and never a pass
expect("trace missing", { [CANARY]: { with: [loaded("commit"), null, loaded("commit")], without: x3(bare) } }, 4, /NOT MEASURED/);
expect("run errored", { [CANARY]: { with: [{ trace: loaded("commit"), error: "timeout" }], without: [bare] } }, 4, /NOT MEASURED/);
expect("truncated trace line", { [CANARY]: { with: [[...loaded("commit"), '{"type":"assist']], without: [bare] } }, 4, /NOT MEASURED/);
expect("an arm that never ran", { [CANARY]: { with: [], without: [] } }, 4, /NOT MEASURED/);
expect("partial run", { [CANARY]: good }, 4, /PARTIAL/i, { partial: true });
expect("red beats not measured", { [CANARY]: { with: [removed, null], without: [bare, bare] } }, 3, /HARNESS RED/);
expect("only unmarked skills: nothing was proven", { "70-ci-debug-lockfile-drift": { with: [[init(), say("x")]], without: [bare] } }, 4, /UNCHECKED/);
expect("all deltas zero is suspect", { [CANARY]: { ...good, delta: 0 } }, 0, /SUSPECT HARNESS/);
assert.equal(check(join(work, "nope")).code, 4); ok("no run.json exits 4");

// --- markers: one source each, in the body, and stale ones go red
{
  const r = spawnSync("node", [CHECK, "--check-markers"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr); ok("repo markers have exactly one source each");
  const m = structuredClone(MARKERS);
  for (const [text, why] of [["no such line anywhere 7f3a", "0 sources"], ["OrchestKit", "many sources"]]) {
    m.skills.commit.marker = text;
    const p = join(work, "markers.json"); writeFileSync(p, JSON.stringify(m));
    const s = spawnSync("node", [CHECK, "--check-markers", "--markers", p], { encoding: "utf8" });
    assert.equal(s.status, 3, why); ok(`marker with ${why} is red`);
  }
}

// --- summariser labels come from tags
{
  const names = ["100-route-review-pr", "104-route-glyph", "118-tune-commit-train-1", "126-tune-neg-review-pr", "128-tune-neg-commit", "135-tune2-neg-write-prd", "90-control-plain-conversion", "12-commit-should-not-fire", CANARY];
  const root = join(work, "sum"); mkdirSync(root);
  const quiet = [init(), say("x")];
  const arm = { "100-route-review-pr": loaded("review-pr"), "104-route-glyph": loaded("glyph"), "118-tune-commit-train-1": loaded("commit"), [CANARY]: loaded("commit") };
  cpSync(outDir(Object.fromEntries(names.map((x) => [x, { with: [arm[x] ?? quiet], without: [bare] }]))), join(root, "r1"), { recursive: true });
  const out = spawnSync("node", [SUMMARISE, root], { encoding: "utf8" }).stdout;
  const row = (x) => out.split("\n").find((l) => l.includes(`\`${x}\``)).split("|").map((s) => s.trim());
  const want = { "100-route-review-pr": ["review-pr", "fire"], "104-route-glyph": ["glyph", "fire"], "118-tune-commit-train-1": ["commit", "fire"], "126-tune-neg-review-pr": ["review-pr", "negative"], "128-tune-neg-commit": ["commit", "negative"], "135-tune2-neg-write-prd": ["write-prd", "negative"], "90-control-plain-conversion": ["control", "negative"], "12-commit-should-not-fire": ["commit", "negative"], [CANARY]: ["commit", "fire"] };
  for (const [x, [skill, kind]] of Object.entries(want)) { assert.equal(row(x)[1], skill, x); assert.equal(row(x)[3], kind, x); }
  ok("summariser labels skill and kind from tags");
  const score = (cases, prep) => {
    const d = join(work, `score-${n++}`); mkdirSync(d); cpSync(outDir(cases), join(d, "20260101T000000Z"), { recursive: true }); prep?.(d);
    const r = spawnSync("node", [SUMMARISE, d], { encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr };
  };
  const shows = /Gate: pass|\+50|mean delta/i;
  for (const [name, cases, code, prep] of [
    ["not loaded", { [CANARY]: { with: [removed], without: [bare] } }, 3],
    ["not measured", { [CANARY]: { with: [null], without: [bare] } }, 4],
    ["a newer run left no run.json", { [CANARY]: good }, 4, (d) => mkdirSync(join(d, "20260102T000000Z"))],
  ]) {
    const r = score(cases, prep); assert.equal(r.code, code, `${name}\n${r.out}`);
    assert.doesNotMatch(r.out, shows, name); assert.match(r.out, /SCORE WITHHELD/, name); ok(`M3 summariser withholds the score: ${name}`);
  }
  const never = score({ [CANARY]: good, "105-route-commit": { with: [quiet], without: [bare] } });
  assert.equal(never.code, 5, never.out); assert.doesNotMatch(never.out, /Gate: pass/); ok("M5 summariser gate fails when a skill never triggers");
  const fine = score({ [CANARY]: good }); assert.equal(fine.code, 0, fine.out); assert.match(fine.out, shows); ok("M3 a proven run still prints its score");
}
{
  const yml = readFileSync(join(REPO, ".github/workflows/plugin-eval-score.yml"), "utf8");
  // run.json and report.html quote run errors and transcripts, so an allowlist.
  const paths = yml.split(/uses: actions\/upload-artifact/).slice(1).flatMap((s) => [...s.matchAll(/!?evals\/results\S*/g)].map((m) => m[0]));
  assert.deepEqual(paths, ["evals/results/**/summary.md"]); ok("M4 the public artifact holds the checked summary only");
}

// --- the wrapper, end to end, with a stub `claude`
{
  const root = join(work, "repo"), bin = join(work, "bin");
  mkdirSync(bin); mkdirSync(join(root, "plugins/ork"), { recursive: true });
  for (const d of ["scripts", "evals", "manifests"]) cpSync(join(REPO, d), join(root, d), { recursive: true, filter: (p) => !p.includes("/evals/results") });
  mkdirSync(join(root, "src")); cpSync(join(REPO, "src/skills"), join(root, "src/skills"), { recursive: true });
  writeFileSync(join(root, "plugins/ork/plugin.json"), "{}");
  writeFileSync(join(bin, "claude"), `#!/usr/bin/env node
const fs=require("fs"),path=require("path");const a=process.argv.slice(2);
if(a[0]==="--version"){console.log("stub");process.exit(0)}
fs.writeFileSync(process.env.EVAL_STUB_LOG,JSON.stringify({args:a,key:process.env.ANTHROPIC_API_KEY??null,tok:process.env.ANTHROPIC_AUTH_TOKEN??null,simple:process.env.CLAUDE_CODE_SIMPLE??null,ork:process.env.ORK_EVALS_API_KEY??null}));
console.log("TOOL-SAYS mean delta +50");console.error("TOOL-ERR PRIVATE-7f3a");
const mk=(lines)=>{const d=fs.mkdtempSync("/tmp/e-");fs.mkdirSync(d+"/out");const p=d+"/out/trace.jsonl";fs.writeFileSync(p,lines.map(x=>JSON.stringify(x)).join("\\n")+"\\n");return p};
const T=JSON.parse(fs.readFileSync(process.env.EVAL_STUB_TRACES));const arm=(t)=>[{passed:true,turns:1,costUsd:0,judgeCostUsd:0,error:null,graders:[],tracePath:mk(t)}];
fs.writeFileSync(a[a.indexOf("--json")+1],JSON.stringify({partial:false,claudeVersion:"stub",durationSeconds:1,costUsd:0,suite:{ablation:"with-without"},aggregates:{meanDelta:0.5},cases:[{name:"${CANARY}",aggregates:{score:1,scoreWithout:0.5,delta:0.5},arms:{with:arm(T.with),without:arm(T.without)}}]}));
`);
  chmodSync(join(bin, "claude"), 0o755);
  const run = (traces) => {
    const log = join(work, "stub.json"), tf = join(work, "stub-traces.json");
    writeFileSync(tf, JSON.stringify(traces)); rmSync(join(root, "evals/results"), { recursive: true, force: true });
    const r = spawnSync("bash", [join(root, "scripts/run-plugin-eval.sh"), "--case", "10-*"], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, EVAL_STUB_LOG: log, EVAL_STUB_TRACES: tf, ORK_EVALS_API_KEY: "stub", ANTHROPIC_API_KEY: "stub-a", ANTHROPIC_AUTH_TOKEN: "stub-b", CLAUDE_CODE_SIMPLE: "1" } });
    const res = join(root, "evals/results"), out = join(res, readdirSync(res)[0]);
    const sandboxes = ["with", "without"].map((arm) => dirname(dirname(JSON.parse(readFileSync(join(out, "run.json"), "utf8")).cases[0].arms[arm][0].tracePath)));
    const left = sandboxes.filter((d) => existsSync(d)); for (const d of left) rmSync(d, { recursive: true, force: true });
    return { code: r.status, out: r.stdout + r.stderr, log: JSON.parse(readFileSync(log, "utf8")), traces: existsSync(join(out, "traces")) ? readdirSync(join(out, "traces")) : [], left, summary: existsSync(join(out, "summary.md")) ? readFileSync(join(out, "summary.md"), "utf8") : "" };
  };
  const g = run({ with: loaded("commit"), without: bare });
  assert.equal(g.code, 0, g.out);
  assert.deepEqual([g.log.key, g.log.tok, g.log.simple, g.log.ork], [null, null, null, null]); ok("wrapper withholds API credentials, the evals key and bare mode");
  assert.ok(g.log.args.includes("--keep-temp") && g.log.args.includes("--no-publish"));
  assert.deepEqual(g.traces.filter((f) => f.endsWith(".jsonl")).sort(), [`${CANARY}.with.1.jsonl`, `${CANARY}.without.1.jsonl`]); ok("wrapper keeps the traces");
  assert.deepEqual(g.left, []); ok("wrapper deletes the kept sandboxes");
  const shown = /Gate: pass|\+50|PRIVATE-7f3a/;
  const b = run({ with: removed, without: bare });
  assert.equal(b.code, 3, b.out); ok("wrapper exits 3 when the skill is removed");
  assert.doesNotMatch(b.out + b.summary, shown); assert.match(b.summary, /SCORE WITHHELD/); ok("M3 wrapper prints no score on exit 3");
  const u = run({ with: loaded("commit"), without: [say("x")] });
  assert.equal(u.code, 4, u.out); assert.doesNotMatch(u.out + u.summary, shown); assert.match(u.summary, /SCORE WITHHELD/); ok("M3 wrapper prints no score on exit 4");
}
console.log(`ok: test-check-skill-loaded (${passed} checks)`);
