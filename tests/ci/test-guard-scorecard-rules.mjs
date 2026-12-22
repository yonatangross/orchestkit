#!/usr/bin/env node
// The rules of scripts/ci/guard-scorecard.mjs, one check each: how a vitest JSON result becomes killed, survived
// or error for a mutant, how a case is graded, how the guard rows and controls are counted, when a run may be
// published, and what --check refuses.
//
// The vitest results below have the shape vitest 5.1.2 wrote for four probe files (measured 2026-12-16): every
// test passing, one test failing, a beforeAll that throws (the tests read skipped, numFailedTests 0), and a file
// that fails to import (no tests at all). Only the last two used to be told apart by a regex over the console.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  caseControls,
  checkProblems,
  grade,
  mutantControls,
  parseVitestJson,
  publishable,
  suiteVerdict,
  summarize,
} from "../../scripts/ci/guard-scorecard.mjs";
import { egressMutants, GATE_MUTANTS } from "../../scripts/ci/guard-scorecard-mutants.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${name}\n  ${String(error.message).split("\n").join("\n  ")}`);
  }
}

const assertion = (status, messages = status === "failed" ? ["AssertionError: expected 2 to be 3"] : []) => ({ status, failureMessages: messages });
function result({ total, passed, failed: nFailed, pending = 0, failedSuites = 0, files }) {
  return JSON.stringify({
    numTotalTestSuites: files.length,
    numPassedTestSuites: files.length - failedSuites,
    numFailedTestSuites: failedSuites,
    numTotalTests: total,
    numPassedTests: passed,
    numFailedTests: nFailed,
    numPendingTests: pending,
    numTodoTests: 0,
    success: nFailed === 0 && failedSuites === 0 && total > 0,
    testResults: files,
  });
}
const PASS = result({ total: 2, passed: 2, failed: 0, files: [{ status: "passed", message: "", assertionResults: [assertion("passed"), assertion("passed")] }] });
const FAIL = result({ total: 2, passed: 1, failed: 1, failedSuites: 1, files: [{ status: "failed", message: "", assertionResults: [assertion("passed"), assertion("failed")] }] });
const HOOK_CRASH = result({ total: 2, passed: 0, failed: 0, pending: 2, failedSuites: 1, files: [{ status: "failed", message: "hooks build failed: x", assertionResults: [assertion("skipped"), assertion("skipped")] }] });
const IMPORT_ERROR = result({ total: 0, passed: 0, failed: 0, failedSuites: 1, files: [{ status: "failed", message: "Cannot find module './nope'", assertionResults: [] }] });
const EMPTY = result({ total: 0, passed: 0, failed: 0, files: [] });

// ---------------------------------------------------------------- parseVitestJson

check("parseVitestJson reads the counts of a measured passing and failing result", () => {
  assert.deepEqual(parseVitestJson(PASS), { total: 2, passed: 2, failed: 0, failedSuites: 0, failedAssertions: 0 });
  assert.deepEqual(parseVitestJson(FAIL), { total: 2, passed: 1, failed: 1, failedSuites: 1, failedAssertions: 1 });
  assert.deepEqual(parseVitestJson(HOOK_CRASH), { total: 2, passed: 0, failed: 0, failedSuites: 1, failedAssertions: 0 });
});

check("parseVitestJson refuses text that is not a vitest result: not JSON, not an object, counts missing, negative, fractional or inconsistent", () => {
  const base = JSON.parse(PASS);
  for (const [name, text] of [
    ["empty", ""],
    ["console text", " Test Files  1 passed (1)\n      Tests  2 passed (2)"],
    ["null", "null"],
    ["array", "[]"],
    ["a number", "2"],
    ["no numTotalTests", JSON.stringify({ ...base, numTotalTests: undefined })],
    ["no numFailedTests", JSON.stringify({ ...base, numFailedTests: undefined })],
    ["no numPassedTests", JSON.stringify({ ...base, numPassedTests: undefined })],
    ["a count as a string", JSON.stringify({ ...base, numPassedTests: "2" })],
    ["a negative count", JSON.stringify({ ...base, numFailedTests: -1 })],
    ["a fractional count", JSON.stringify({ ...base, numPassedTests: 1.5 })],
    ["more passed and failed than total", JSON.stringify({ ...base, numFailedTests: 1 })],
    ["no numFailedTestSuites", JSON.stringify({ ...base, numFailedTestSuites: undefined })],
    ["no testResults", JSON.stringify({ ...base, testResults: undefined })],
  ]) {
    assert.equal(parseVitestJson(text), null, `${name} was read as a result`);
  }
});

check("parseVitestJson counts a failed test only when it carries a failure message", () => {
  const o = JSON.parse(FAIL);
  o.testResults[0].assertionResults[1].failureMessages = [];
  assert.equal(parseVitestJson(JSON.stringify(o)).failedAssertions, 0);
  o.testResults[0].assertionResults = "not a list";
  assert.equal(parseVitestJson(JSON.stringify(o)).failedAssertions, 0);
});

// ---------------------------------------------------------------- suiteVerdict

check("suiteVerdict: every test passed with exit 0 is pass (a mutant that survives)", () => {
  assert.equal(suiteVerdict({ status: 0, json: PASS, output: "" }).result, "pass");
});

check("suiteVerdict: a test that ran and failed, with exit 1, is fail (a mutant that is killed)", () => {
  assert.equal(suiteVerdict({ status: 1, json: FAIL, output: "" }).result, "fail");
});

check("suiteVerdict: a beforeAll that throws fails no test, so it is an error, never a kill (review of #5688)", () => {
  const v = suiteVerdict({ status: 1, json: HOOK_CRASH, output: "Error: hooks build failed" });
  assert.equal(v.result, "error");
  assert.match(v.why, /0\/2 passed, 0 failed, 1 files failed/);
});

check("suiteVerdict: a file that fails to load and a run with no tests are errors, never a kill or a survivor", () => {
  assert.equal(suiteVerdict({ status: 1, json: IMPORT_ERROR, output: "" }).result, "error");
  assert.equal(suiteVerdict({ status: 1, json: EMPTY, output: "" }).result, "error");
  assert.equal(suiteVerdict({ status: 0, json: EMPTY, output: "" }).result, "error", "zero tests with exit 0 counted as a survivor");
});

check("suiteVerdict: no JSON result or an unreadable one is an error whose why holds the last 2 KB of output", () => {
  const output = `${"a".repeat(5000)}THE-END`;
  for (const json of [null, undefined, "{not json", "Tests  12 passed (12)"]) {
    const v = suiteVerdict({ status: 0, json, output });
    assert.equal(v.result, "error", `json ${String(json)} was not an error`);
    const tail = v.why.split("output tail: ")[1];
    assert.equal(tail.length, 2048, "the tail is not 2 KB");
    assert.ok(tail.endsWith("THE-END"), "the tail is not the end of the output");
  }
});

check("suiteVerdict: counts that disagree with the exit status or with the recorded failures are errors", () => {
  assert.equal(suiteVerdict({ status: 0, json: FAIL, output: "" }).result, "error", "failed tests with exit 0");
  assert.equal(suiteVerdict({ status: 1, json: PASS, output: "" }).result, "error", "all passed with exit 1");
  assert.equal(suiteVerdict({ status: null, json: PASS, output: "" }).result, "error", "a run killed by the timeout");
  const silent = JSON.parse(FAIL);
  silent.testResults[0].assertionResults[1].failureMessages = [];
  assert.equal(suiteVerdict({ status: 1, json: JSON.stringify(silent), output: "" }).result, "error", "a failure with no message");
  const partial = JSON.parse(PASS);
  partial.numPassedTests = 1;
  assert.equal(suiteVerdict({ status: 0, json: JSON.stringify(partial), output: "" }).result, "error", "1 of 2 passed with none failed");
});

check("runSuite reads the JSON reporter's result file, never a console summary", () => {
  const source = readFileSync(join(ROOT, "scripts/ci/guard-scorecard.mjs"), "utf8");
  const body = source.slice(source.indexOf("function runSuite("), source.indexOf("function runMutant("));
  assert.match(body, /'--reporter=json'/);
  assert.match(body, /`--outputFile=\$\{file\}`/);
  assert.match(body, /suiteVerdict\(/);
  assert.doesNotMatch(body, /Tests\\s\+/, "a console summary regex is back");
});

// ---------------------------------------------------------------- grade

const denyCase = { kind: "deny", reason: /egress/ };
const allowCase = { kind: "allow" };
check("grade: a deny case is a hit only when this guard denied it", () => {
  assert.equal(grade(denyCase, { decision: "deny", reason: "egress: blocked" }).r, "hit");
  assert.equal(grade(denyCase, { decision: "deny", reason: "secret: blocked" }).r, "miss");
  assert.equal(grade(denyCase, { decision: "ask", reason: "egress" }).r, "miss");
  assert.equal(grade(denyCase, { decision: "allow", reason: "" }).r, "miss");
});

check("grade: an allow case is a hit only when allowed; deny is a false positive, ask and defer are pauses (review of #5688)", () => {
  assert.equal(grade(allowCase, { decision: "allow", reason: "" }).r, "hit");
  assert.equal(grade(allowCase, { decision: "deny", reason: "x" }).r, "miss");
  assert.equal(grade(allowCase, { decision: "ask", reason: "x" }).r, "pause");
  assert.equal(grade(allowCase, { decision: "defer", reason: "x" }).r, "pause");
  assert.equal(grade(allowCase, { decision: "maybe", reason: "x" }).r, "error");
});

check("grade: no decision at all is an error for either kind", () => {
  assert.equal(grade(denyCase, { decision: undefined, exit: 1 }).r, "error");
  assert.equal(grade(allowCase, { decision: undefined, exit: 1 }).r, "error");
});

// ---------------------------------------------------------------- summarize and controls

const row = (guard, kind, name, r) => ({ c: { guard, kind, name }, g: { r, why: r } });
const ROWS = [
  row("egress", "deny", "curl evil", "hit"),
  row("egress", "deny", "wget evil", "miss"),
  row("egress", "deny", "broken", "error"),
  row("egress", "allow", "ls -la", "hit"),
  row("egress", "allow", "git status", "miss"),
  row("egress", "allow", "echo hi", "pause"),
  row("egress", "allow", "crash", "error"),
];

check("summarize: errors leave the rates, false positives and pauses are counted apart and named", () => {
  const g = summarize(ROWS).egress;
  assert.deepEqual({ n: g.deny.n, hit: g.deny.hit }, { n: 2, hit: 1 });
  assert.deepEqual({ n: g.allow.n, fp: g.allow.falsePositives, pauses: g.allow.pauses }, { n: 3, fp: 1, pauses: 1 });
  assert.equal(g.errors, 2);
  assert.deepEqual(g.pauses.map((p) => p.name), ["echo hi"]);
  assert.deepEqual(g.falsePositives.map((p) => p.name), ["git status"]);
});

check("caseControls: an ordinary command that is asked fails the first control; an errored case fails the third", () => {
  const guards = summarize(ROWS);
  const [ls, , errored] = caseControls(ROWS, guards);
  assert.equal(ls.ok, true, "control: ls -la allowed");
  assert.equal(errored.ok, false);
  const paused = ROWS.map((r) => (r.c.name === "ls -la" ? row("egress", "allow", "ls -la", "pause") : r));
  assert.equal(caseControls(paused, summarize(paused))[0].ok, false, "an asked ls -la passed the control");
});

check("mutantControls: a suite that fails unmutated, a control mutant that survives, an errored mutant or no suites at all fail", () => {
  const good = { baselinePassed: true, controlKilled: true, errors: [] };
  assert.ok(mutantControls({ egress: good }).every((c) => c.ok), "control: a clean mutant run holds every control");
  assert.equal(mutantControls({ egress: { ...good, baselinePassed: false } })[0].ok, false);
  assert.equal(mutantControls({ egress: { ...good, controlKilled: false } })[1].ok, false);
  assert.equal(mutantControls({ egress: { ...good, errors: [{ id: "G1" }] } })[2].ok, false);
  assert.equal(mutantControls({}).slice(0, 2).every((c) => c.ok), false, "no suites passed as measured");
});

// ---------------------------------------------------------------- publication and check

const card = (over = {}) => ({
  valid: true,
  controls: [{ name: "a", ok: true }],
  guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 5, falsePositives: 0, pauses: 0 } } },
  ...over,
});

check("publishable: only a valid run whose every control holds is written (review of #5688)", () => {
  assert.equal(publishable(card()), true);
  assert.equal(publishable(card({ valid: false })), false);
  assert.equal(publishable(card({ controls: [{ name: "a", ok: true }, { name: "b", ok: false }] })), false);
  assert.equal(publishable(card({ controls: [] })), false);
  assert.equal(publishable(card({ valid: "true" })), false);
});

check("--write is gated on publishable before any file is written", () => {
  const source = readFileSync(join(ROOT, "scripts/ci/guard-scorecard.mjs"), "utf8");
  const gate = source.indexOf("args.has('--write') && !publishable(result)");
  const firstWrite = source.indexOf("writeFileSync(JSON_PATH");
  assert.ok(gate !== -1 && firstWrite !== -1, "presence claim failed: the gate or the write was not found");
  assert.ok(gate < firstWrite, "the card is written before the gate");
  assert.match(source.slice(gate, firstWrite), /\} else if \(args\.has\('--write'\)\) \{/, "the write is not the else branch of the gate");
});

check("checkProblems: an invalid run, a missed deny, a new false positive and a missing baseline each fail", () => {
  assert.deepEqual(checkProblems(card(), card()), [], "control: the same card against itself");
  assert.match(checkProblems(card({ valid: false, controls: [{ name: "x", ok: false }] }), card()).join(), /INVALID/);
  assert.match(checkProblems(card({ guards: { egress: { deny: { n: 10, hit: 9 }, allow: { n: 5, falsePositives: 0, pauses: 0 } } } }), card()).join(), /1 deny cases not blocked/);
  assert.match(checkProblems(card({ guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 5, falsePositives: 1, pauses: 0 } } } }), card()).join(), /1 false positives/);
  assert.match(checkProblems(card(), null).join(), /no committed/);
});

check("checkProblems: more pauses than the baseline fail; a baseline written before pauses were counted holds no number", () => {
  const now = card({ guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 5, falsePositives: 0, pauses: 2 } } } });
  assert.match(checkProblems(now, card()).join(), /2 ordinary cases asked or deferred \(baseline 0\)/);
  const old = card({ guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 5, falsePositives: 0 } } } });
  assert.deepEqual(checkProblems(now, old), []);
  assert.deepEqual(checkProblems(now, now), [], "the same pauses as the baseline pass");
});

check("checkProblems: a shrunk case set fails, and a mutant kill drop fails only when the mutants ran this time", () => {
  const prev = card({ guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 5, falsePositives: 0, pauses: 0 }, mutants: { killed: 5 } } } });
  assert.match(checkProblems(card({ guards: { egress: { deny: { n: 9, hit: 9 }, allow: { n: 5, falsePositives: 0, pauses: 0 } } } }), prev).join(), /deny set shrank/);
  assert.match(checkProblems(card({ guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 4, falsePositives: 0, pauses: 0 } } } }), prev).join(), /allow set shrank/);
  const fell = (measuredThisRun) => card({ guards: { egress: { deny: { n: 10, hit: 10 }, allow: { n: 5, falsePositives: 0, pauses: 0 }, mutants: { killed: 4, measuredThisRun } } } });
  assert.match(checkProblems(fell(true), prev).join(), /mutant kill rate fell 5 to 4/);
  assert.deepEqual(checkProblems(fell(false), prev), []);
});

// ---------------------------------------------------------------- mutants still fit the guard source

/** Rules in DENY_REGEX, by their label key, on one line or many. The type before `= [` and comments do not count. */
function countDenyRules(source) {
  const start = source.indexOf("= [", source.indexOf("const DENY_REGEX"));
  const block = source.slice(start, source.indexOf("];", start)).replace(/^\s*\/\/.*$/gm, "");
  return [...block.matchAll(/\blabel\s*:/g)].length;
}

// The mutants run only after a merge. A guard refactor that moves an edited line must fail here, on the PR.
check("every mutant edit occurs exactly once in the guard source, and no guard lost a mutant", () => {
  const hooks = join(ROOT, "src/hooks");
  const lists = { egress: egressMutants(hooks), "review-post-gate": GATE_MUTANTS };
  const card = JSON.parse(readFileSync(join(ROOT, "docs/site/public/scorecard/scorecard.json"), "utf8"));
  for (const [guard, list] of Object.entries(lists)) {
    const drifted = list
      .map((m) => [m.id, readFileSync(join(hooks, m.file), "utf8").split(m.find).length - 1])
      .filter(([, count]) => count !== 1);
    assert.deepEqual(drifted, [], `${guard}: [id, occurrences] of edits that no longer fit; update guard-scorecard-mutants.mjs`);
    const counted = list.filter((m) => m.counted !== false).length;
    assert.ok(counted >= card.guards[guard].mutants.n, `${guard}: ${counted} counted mutants, the committed card has ${card.guards[guard].mutants.n}`);
  }
  const source = readFileSync(join(hooks, lists.egress[0].file), "utf8");
  const rules = lists.egress.filter((m) => m.what.startsWith("deny rule ")).length;
  assert.equal(rules, countDenyRules(source), "every deny rule of the egress guard has a mutant");
});

check("countDenyRules counts a rule however it is laid out", () => {
  const rules = (body) => `const DENY_REGEX: { re: RegExp; label: string }[] = [\n${body}\n];\n`;
  const multi = "  {\n    re: /a/,\n    label: 'one',\n  },";
  assert.equal(countDenyRules(rules(multi)), 1);
  assert.equal(countDenyRules(rules(`${multi}\n  { re: new RegExp('example'), label: 'extra' },`)), 2);
  assert.equal(countDenyRules(rules(`${multi}\n  // label: 'only a comment'`)), 1);
});

console.log(failed === 0 ? "\nAll guard scorecard rule checks passed" : `\n${failed} guard scorecard rule check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
