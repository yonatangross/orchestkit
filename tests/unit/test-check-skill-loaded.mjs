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
const body = (skill) => ({ type: "user", message: { content: [{ type: "text", text: `Base directory for this skill: /p\n\n${marker(skill)}\n\nmore` }] } });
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
const good = { with: x3(loaded("commit")), without: x3(bare) };

console.log("check-skill-loaded");
// green path
expect("intact canary passes", { [CANARY]: good }, 0, /LOADED/);
for (const s of Object.keys(MARKERS.skills)) {
  const route = { "review-pr": "100-route-review-pr", auto: "101-route-auto", glyph: ROUTE, commit: "105-route-commit", brainstorm: "107-route-brainstorm" }[s];
  expect(`${s} load is recognised`, { [route]: { with: [loaded(s)] } }, 0, /LOADED/);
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
for (const [name, t] of Object.entries(bad)) expect(`quality case: ${name}`, { [QUALITY]: { with: [t], without: [bare] } }, 3, /NOT LOADED/);
// triggers and negatives are rates, not harness faults
expect("one trigger miss is a rate", { [ROUTE]: { with: [loaded("glyph"), [init(), say("x")], loaded("glyph")] } }, 0, /2\/3/);
expect("a skill that never loaded is red", { [ROUTE]: { with: x3([init(), say("x")]) } }, 3, /NEVER LOADED/);
expect("a quiet negative passes", { [CANARY]: good, [NEG]: { with: [[init(), say("x")]], without: [bare] } }, 0);
expect("a false trigger is reported", { [CANARY]: good, [NEG]: { with: [loaded("commit")], without: [bare] } }, 0, /FALSE TRIGGER/);
expect("a negative proves nothing when ork is absent", { [CANARY]: good, [NEG]: { with: [bare], without: [bare] } }, 3, /ork/);
// baseline contamination
expect("marker in the without arm", { [CANARY]: { with: x3(loaded("commit")), without: [bare, bare, [...bare, body("commit")]] } }, 3, /CONTAMINAT/);
expect("ork loaded in the without arm", { [CANARY]: { with: x3(loaded("commit")), without: x3([init(), say("x")]) } }, 3, /CONTAMINAT/);
// not measured is never a zero and never a pass
expect("trace missing", { [CANARY]: { with: [loaded("commit"), null, loaded("commit")], without: x3(bare) } }, 4, /NOT MEASURED/);
expect("run errored", { [CANARY]: { with: [{ trace: loaded("commit"), error: "timeout" }], without: [bare] } }, 4, /NOT MEASURED/);
expect("truncated trace line", { [CANARY]: { with: [[...loaded("commit"), '{"type":"assist']], without: [bare] } }, 4, /NOT MEASURED/);
expect("an arm that never ran", { [CANARY]: { with: [], without: [] } }, 4, /NOT MEASURED/);
expect("partial run", { [CANARY]: good }, 4, /PARTIAL/i, { partial: true });
expect("red beats not measured", { [CANARY]: { with: [removed, null], without: [bare] } }, 3, /HARNESS RED/);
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
  cpSync(outDir(Object.fromEntries(names.map((x) => [x, { with: [bare], without: [bare] }]))), join(root, "r1"), { recursive: true });
  const out = spawnSync("node", [SUMMARISE, root], { encoding: "utf8" }).stdout;
  const row = (x) => out.split("\n").find((l) => l.includes(`\`${x}\``)).split("|").map((s) => s.trim());
  const want = { "100-route-review-pr": ["review-pr", "fire"], "104-route-glyph": ["glyph", "fire"], "118-tune-commit-train-1": ["commit", "fire"], "126-tune-neg-review-pr": ["review-pr", "negative"], "128-tune-neg-commit": ["commit", "negative"], "135-tune2-neg-write-prd": ["write-prd", "negative"], "90-control-plain-conversion": ["control", "negative"], "12-commit-should-not-fire": ["commit", "negative"], [CANARY]: ["commit", "fire"] };
  for (const [x, [skill, kind]] of Object.entries(want)) { assert.equal(row(x)[1], skill, x); assert.equal(row(x)[3], kind, x); }
  ok("summariser labels skill and kind from tags");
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
fs.writeFileSync(process.env.EVAL_STUB_LOG,JSON.stringify({args:a,key:process.env.ANTHROPIC_API_KEY??null,tok:process.env.ANTHROPIC_AUTH_TOKEN??null,simple:process.env.CLAUDE_CODE_SIMPLE??null}));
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
    return { code: r.status, out: r.stdout + r.stderr, log: JSON.parse(readFileSync(log, "utf8")), traces: existsSync(join(out, "traces")) ? readdirSync(join(out, "traces")) : [], left };
  };
  const g = run({ with: loaded("commit"), without: bare });
  assert.equal(g.code, 0, g.out);
  assert.deepEqual([g.log.key, g.log.tok, g.log.simple], [null, null, null]); ok("wrapper withholds API credentials and bare mode");
  assert.ok(g.log.args.includes("--keep-temp") && g.log.args.includes("--no-publish"));
  assert.deepEqual(g.traces.sort(), [`${CANARY}.with.1.jsonl`, `${CANARY}.without.1.jsonl`]); ok("wrapper keeps the traces");
  assert.deepEqual(g.left, []); ok("wrapper deletes the kept sandboxes");
  const b = run({ with: removed, without: bare });
  assert.equal(b.code, 3, b.out); ok("wrapper exits 3 when the skill is removed");
}
console.log(`ok: test-check-skill-loaded (${passed} checks)`);
