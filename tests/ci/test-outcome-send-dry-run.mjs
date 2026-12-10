#!/usr/bin/env node
// `ork:analytics outcomes send` in this slice is a DRY RUN: it prints the exact records that would be sent and
// sends nothing. There is no network code behind it and no confirm flag.
//
// Every check names the literal output that would be absent if the thing under test were broken. An absence
// claim ("nothing was sent", "no socket was opened") is always paired with the presence claim it depends on
// (the dry-run payload was captured and printed), so it cannot be true of a command that did nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "../../src/skills/analytics/scripts/outcomes.mjs");
const BLOCK_NETWORK = join(here, "fixtures/outcome-recorder-block-network.mjs");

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

const root = mkdtempSync(join(tmpdir(), "ork-outcome-send-"));
let counter = 0;
function scratch(label) {
  counter += 1;
  const dir = join(root, `${label}-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function run(args, { analytics = scratch("analytics"), env = {}, nodeArgs = [] } = {}) {
  const result = spawnSync(process.execPath, [...nodeArgs, SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ORK_ANALYTICS_DIR: analytics, ...env },
  });
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    json = null;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json, analytics };
}

const PTY_DRIVER = [
  "import os, pty, select, sys",
  "argv = sys.argv[1:]",
  "answer = os.environ.get('TTY_ANSWER', 'YES').encode() + b'\\n'",
  "seat = os.environ.get('TTY_SEAT', 'abc').encode() + b'\\n'",
  "seat_sent = False",
  "pid, fd = pty.fork()",
  "if pid == 0:",
  "    os.execv(argv[0], argv)",
  "buf = b''; sent = False",
  "while True:",
  "    ready, _, _ = select.select([fd], [], [], 10)",
  "    if not ready: break",
  "    try: chunk = os.read(fd, 4096)",
  "    except OSError: break",
  "    if not chunk: break",
  "    buf += chunk",
  "    if not sent and b'Type YES' in buf:",
  "        os.write(fd, answer); sent = True",
  "    if sent and not seat_sent and b'Seat label' in buf:",
  "        os.write(fd, seat); seat_sent = True",
  "_, status = os.waitpid(pid, 0)",
  "sys.stdout.write(buf.decode(errors='replace'))",
  "sys.exit(os.waitstatus_to_exitcode(status))",
].join("\n");
function runTty(args, analytics, { seat = "abc" } = {}) {
  const result = spawnSync("python3", ["-c", PTY_DRIVER, process.execPath, SCRIPT, ...args], {
    encoding: "utf8", env: { ...process.env, ORK_ANALYTICS_DIR: analytics, TTY_ANSWER: "YES", TTY_SEAT: seat },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
const grant = (analytics) => runTty(["setting", "set", "seats"], analytics);

const PRD_HEADINGS = ["Summary", "Contacts", "Background", "Objective", "Market Segments", "Value Propositions", "Solution", "Release"];
const prdText = PRD_HEADINGS.map((name, index) => `## ${index + 1}. ${name}\nThis section holds real content for the grader.\n`).join("\n");

// A consented analytics directory holding `count` real records written by the real recorder.
function consented(count = 2) {
  const analytics = scratch("analytics");
  const granted = grant(analytics);
  assert.equal(granted.status, 0, `grant failed: ${granted.stdout}`);
  const prd = join(scratch("prd"), "PRD-x.md");
  writeFileSync(prd, prdText);
  for (let index = 0; index < count; index += 1) {
    const recorded = run(["record", "--skill", "write-prd", "--prd", prd, "--started-ms", String(Date.now() - 120000)], { analytics });
    assert.equal(recorded.status, 0, `record failed: ${recorded.stderr}`);
  }
  return analytics;
}
const rowsFile = (analytics) => join(analytics, "skill-outcomes.jsonl");
const rowsOf = (analytics) => readFileSync(rowsFile(analytics), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const putRows = (analytics, rows) => writeFileSync(rowsFile(analytics), rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n") + "\n");
const snapshot = (dir) => readdirSync(dir).sort().map((name) => `${name}:${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}:${statSync(join(dir, name)).mtimeMs}`).join("\n");

// ---- the payload is captured and readable (presence claim every absence claim below depends on) ----
check("with an active grant, send prints every recorded row exactly, as a dry run that sent nothing", () => {
  const analytics = consented(2);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.mode, "dry-run");
  assert.equal(result.json.sent, false);
  assert.deepEqual(result.json.refused, []);
  assert.equal(result.json.would_send.length, 2, "the two recorded rows were not listed");
  assert.deepEqual(result.json.would_send, rowsOf(analytics));
  assert.equal(result.json.count, 2);
});

check("a consented directory with no rows file prints an empty list and succeeds", () => {
  const analytics = scratch("analytics");
  grant(analytics);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.json.would_send, []);
  assert.equal(result.json.count, 0);
});

// ---- refusals: no active grant means nothing is read or printed ----
const SEEDED = (analytics) => {
  // A row that would be valid, written by hand, so the refusal is about the setting and not about the row.
  const [row] = rowsOf(analytics);
  return row;
};

check("unset: send refuses with no_active_grant and prints no record (control: the same row is listed under a grant)", () => {
  const consentedDir = consented(1);
  const row = SEEDED(consentedDir);
  assert.equal(run(["send"], { analytics: consentedDir }).json.would_send.length, 1, "control: the row is not listed under a grant");
  const analytics = scratch("analytics");
  putRows(analytics, [row]);
  const before = snapshot(analytics);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "", "a record was printed with no grant");
  assert.match(result.stderr, /no_active_grant/);
  assert.equal(snapshot(analytics), before, "send touched the directory without a grant");
});

check("unset with no analytics directory at all: send refuses and creates no directory", () => {
  const missing = join(scratch("parent"), "never-created");
  const result = run(["send"], { analytics: missing });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no_active_grant/);
  assert.equal(existsSync(missing), false, "send created the analytics directory with no grant");
});

check("off: send refuses and prints no record", () => {
  const analytics = consented(1);
  const off = run(["setting", "set", "off"], { analytics });
  assert.equal(off.status, 0, off.stderr);
  putRows(analytics, [{ ...JSON.parse(JSON.stringify(rowsOf(consented(1))[0])) }]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no_active_grant/);
});

check("withdrawn: a row put back after withdrawal is still refused and not printed", () => {
  const analytics = consented(1);
  const row = SEEDED(analytics);
  run(["setting", "set", "off"], { analytics });
  putRows(analytics, [row]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no_active_grant/);
});

check("an unreadable setting file reads as no grant", () => {
  const analytics = consented(1);
  writeFileSync(join(analytics, "outcomes-setting.json"), "{ not json");
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no_active_grant/);
});

check("a receipt for an older consent text is no grant", () => {
  const analytics = consented(1);
  const receipts = join(analytics, "outcomes-consent.jsonl");
  const last = readFileSync(receipts, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  last[last.length - 1].consent_version = "0000000000000000";
  writeFileSync(receipts, last.map((row) => JSON.stringify(row)).join("\n") + "\n");
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
});

// ---- the client side allowlist re-check: a bad row is refused and never printed ----
const PLANT = "PLANTED-PROMPT-TEXT-9941";
function oneBad(mutate, reasonPattern, { keepsPlant = true } = {}) {
  const analytics = consented(2);
  const rows = rowsOf(analytics);
  const bad = mutate(JSON.parse(JSON.stringify(rows[0])));
  putRows(analytics, [bad, rows[1]]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1, `a refused row must give exit 1: ${result.stdout}`);
  assert.equal(result.json.would_send.length, 1, "the good row was not listed next to the refused one");
  assert.deepEqual(result.json.would_send[0], rows[1]);
  assert.equal(result.json.refused.length, 1);
  assert.equal(result.json.refused[0].line, 1);
  assert.match(result.json.refused[0].reason, reasonPattern);
  if (keepsPlant) {
    assert.equal(result.stdout.includes(PLANT), false, "a planted value reached stdout");
    assert.equal(result.stderr.includes(PLANT), false, "a planted value reached stderr");
  }
}

check("a row with one extra key is refused (a prompt field)", () => oneBad((row) => ({ ...row, prompt: PLANT }), /^extra_key:prompt$/));
check("a row with a gap field is refused (gap numbers are internal only)", () => oneBad((row) => ({ ...row, gap_score: 3.2 }), /^extra_key:gap_score$/));
check("a row with a missing key is refused", () => oneBad((row) => { delete row.outcome; return row; }, /^missing_key:outcome$/));
check("an outcome outside pass, fail, unknown is refused", () => oneBad((row) => ({ ...row, outcome: PLANT }), /^bad_value:outcome$/));
check("a skill outside the four graded ones is refused", () => oneBad((row) => ({ ...row, skill: PLANT }), /^bad_value:skill$/));
check("a basis outside the closed set is refused", () => oneBad((row) => ({ ...row, basis: PLANT }), /^bad_value:basis$/));
check("a version that carries a path is refused", () => oneBad((row) => ({ ...row, version: "/Users/me/proj" }), /^bad_value:version$/));
check("a day that does not exist is refused", () => oneBad((row) => ({ ...row, day: "2026-02-31" }), /^bad_value:day$/));
check("a record id that is not a uuid is refused", () => oneBad((row) => ({ ...row, record_id: PLANT }), /^bad_value:record_id$/));
check("a seat label outside 2 to 6 lowercase letters or digits is refused", () => oneBad((row) => ({ ...row, seat: "My Seat!" }), /^bad_value:seat$/));
check("a duration that is a raw number is refused", () => oneBad((row) => ({ ...row, duration_bucket: 1234 }), /^bad_value:duration_bucket$/));
check("a cc version that is not a plain version is refused", () => oneBad((row) => ({ ...row, cc_version: PLANT }), /^bad_value:cc_version$/));
check("a row with no consent version is refused", () => oneBad((row) => ({ ...row, consent_version: null }), /^no_consent$/));
check("a row recorded under another consent text is refused", () => oneBad((row) => ({ ...row, consent_version: "0000000000000000" }), /^consent_version_mismatch$/));
check("a line that is not JSON is refused and its text is not echoed", () => {
  const analytics = consented(2);
  const rows = rowsOf(analytics);
  putRows(analytics, [`{ ${PLANT}`, rows[1]]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.json.refused[0].reason, "not_json");
  assert.equal(result.stdout.includes(PLANT), false);
  assert.equal(result.json.would_send.length, 1);
});
check("a line that is JSON but not an object is refused", () => {
  const analytics = consented(2);
  const rows = rowsOf(analytics);
  putRows(analytics, ["[1,2]", rows[1]]);
  const result = run(["send"], { analytics });
  assert.equal(result.json.refused[0].reason, "not_object");
});
check("a key name that is not a plain name is not echoed", () => {
  const analytics = consented(2);
  const rows = rowsOf(analytics);
  putRows(analytics, [{ ...rows[0], [`/Users/me/${PLANT}`]: 1 }, rows[1]]);
  const result = run(["send"], { analytics });
  assert.equal(result.json.refused[0].reason, "extra_key:unnamed");
  assert.equal(result.stdout.includes(PLANT), false);
});
check("a second row with the same record id is refused", () => {
  const analytics = consented(1);
  const [row] = rowsOf(analytics);
  putRows(analytics, [row, row]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.json.would_send.length, 1);
  assert.equal(result.json.refused[0].line, 2);
  assert.equal(result.json.refused[0].reason, "duplicate_record_id");
});

// ---- nothing leaves, nothing changes ----
check("there is no confirm flag: send with a confirm word is refused and still sends nothing", () => {
  const analytics = consented(1);
  for (const flag of ["--confirm", "--yes", "--send"]) {
    const result = run(["send", flag], { analytics });
    assert.equal(result.status, 2, `${flag}: ${result.stdout}`);
    assert.match(result.stderr, /dry run only/);
    assert.equal(result.stdout, "", `${flag} printed a payload`);
  }
});

check("send opens no socket and starts no network tool (presence: the payload was printed under the block)", () => {
  const analytics = consented(2);
  const dir = scratch("net");
  const marker = join(dir, "network-attempts.txt");
  const result = run(["send"], { analytics, env: { ORK_TEST_NETWORK_MARKER: marker }, nodeArgs: ["--import", BLOCK_NETWORK] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.would_send.length, 2, "presence claim failed: no payload was printed, so the absence below proves nothing");
  assert.equal(existsSync(marker), false, `a network call was attempted: ${existsSync(marker) ? readFileSync(marker, "utf8") : ""}`);
});

check("send reads no url or token from the environment (a planted value never appears in any output)", () => {
  const analytics = consented(1);
  const canary = "CANARY-ENDPOINT-5528";
  const env = { ORK_OUTCOMES_URL: canary, ORK_OUTCOMES_TOKEN: canary, ORK_SEND_URL: canary, ORK_SEND_TOKEN: canary, HTTPS_PROXY: `http://${canary}:1` };
  const result = run(["send"], { analytics, env });
  assert.equal(result.json.would_send.length, 1, "presence claim failed");
  assert.equal(result.stdout.includes(canary) || result.stderr.includes(canary), false);
});

check("send changes nothing under the analytics directory (same files, same bytes, same mtimes)", () => {
  const analytics = consented(2);
  const before = snapshot(analytics);
  const result = run(["send"], { analytics });
  assert.equal(result.json.would_send.length, 2, "presence claim failed");
  assert.equal(snapshot(analytics), before);
});

check("run twice, diff the result: identical output both times and an unchanged directory", () => {
  const analytics = consented(3);
  const first = run(["send"], { analytics });
  const second = run(["send"], { analytics });
  assert.equal(first.json.would_send.length, 3, "presence claim failed");
  assert.equal(second.stdout, first.stdout);
});

check("send with a refused row exits 1 even though good rows were listed (a routine must notice)", () => {
  const analytics = consented(2);
  const rows = rowsOf(analytics);
  putRows(analytics, [{ ...rows[0], extra: 1 }, rows[1]]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.equal(result.json.count, 1);
});

check("the in-lock re-check is pinned: a setting switched off while send waits for the lock lists nothing (control: with no switch it lists the rows)", () => {
  const raceFixture = join(here, "fixtures/outcome-recorder-lock-race.mjs");
  const race = (analytics, action) => {
    const result = spawnSync(process.execPath, [raceFixture, analytics, SCRIPT, "send"], { encoding: "utf8", env: { ...process.env, ...(action ? { ORK_TEST_RACE_ACTION: action } : {}) } });
    return JSON.parse(result.stdout);
  };
  const control = race(consented(2), null);
  assert.equal(control.code, 0, "control: send did not succeed after waiting for the lock");
  assert.equal(JSON.parse(control.stdout).count, 2, "control: the rows were not listed");
  const raced = race(consented(2), "setting-off-no-receipt");
  assert.equal(raced.code, 1, "send listed rows although the setting was off when the lock was taken");
  assert.equal(raced.stdout, "", "a record was printed after the setting went off");
  assert.equal(raced.lockLeft, false, "the lock file was left behind");
});

console.log(failed === 0 ? "\nAll outcome send dry run checks passed" : `\n${failed} outcome send dry run check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
