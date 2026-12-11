#!/usr/bin/env node
// `ork:analytics outcomes send` in this slice is a DRY RUN: it prints the exact records that would be sent and
// sends nothing. There is no network code behind it and no confirm flag.
//
// Every check names the literal output that would be absent if the thing under test were broken. An absence
// claim ("nothing was sent", "no socket was opened") is always paired with the presence claim it depends on
// (the dry-run payload was captured and printed), so it cannot be true of a command that did nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "../../src/skills/analytics/scripts/outcomes.mjs");
const BLOCK_NETWORK = join(here, "fixtures/outcome-recorder-block-network.mjs");
const ENV_TRAP = join(here, "fixtures/outcome-send-env-trap.mjs");
const NO_NOFOLLOW = join(here, "fixtures/outcome-send-no-nofollow.mjs");
// The module under test, for the pure rules (the wire key list and the trust rule for a file). A name that does not
// exist yet is simply undefined here, so the check that needs it fails instead of the whole file.
const outcomes = await import("../../src/skills/analytics/scripts/outcomes.mjs");

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${name}\n  ${String(error.message).split("\n").join("\n  ")}`);
    // Opt-in for a mutation sweep: stop at the first failing check, which is all a killed mutant needs to show.
    if (process.env.ORK_TEST_BAIL === "1") process.exit(1);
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
    timeout: 30000,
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
// The listed form of a local row: the seat label stays on the machine and is not part of what would be sent.
const wire = ({ seat, ...rest }) => rest;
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
  assert.deepEqual(result.json.would_send, rowsOf(analytics).map(wire));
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
  assert.deepEqual(result.json.would_send[0], wire(rows[1]));
  assert.equal(result.json.refused.length, 1);
  assert.equal(result.json.refused[0].line, 1);
  assert.match(result.json.refused[0].reason, reasonPattern);
  if (keepsPlant) {
    assert.equal(result.stdout.includes(PLANT), false, "a planted value reached stdout");
    assert.equal(result.stderr.includes(PLANT), false, "a planted value reached stderr");
  }
}

check("a row with one extra key is refused (a prompt field)", () => oneBad((row) => ({ ...row, prompt: PLANT }), /^extra_key$/));
check("a row with a gap field is refused (gap numbers are internal only)", () => oneBad((row) => ({ ...row, gap_score: 3.2 }), /^extra_key$/));
check("a row with a missing key is refused", () => oneBad((row) => { delete row.outcome; return row; }, /^missing_key:outcome$/));
check("an outcome outside pass, fail, unknown is refused", () => oneBad((row) => ({ ...row, outcome: PLANT }), /^bad_value:outcome$/));
check("a skill outside the four graded ones is refused", () => oneBad((row) => ({ ...row, skill: PLANT }), /^bad_value:skill$/));
check("a basis outside the closed set is refused", () => oneBad((row) => ({ ...row, basis: PLANT }), /^bad_value:basis$/));
check("a version that carries a path is refused", () => oneBad((row) => ({ ...row, version: "/Users/me/proj" }), /^bad_value:version$/));
check("a day that does not exist is refused (month 13 is the one that makes Date.toISOString throw)", () => {
  oneBad((row) => ({ ...row, day: "2026-13-01" }), /^bad_value:day$/);
  oneBad((row) => ({ ...row, day: "2026-02-31" }), /^bad_value:day$/);
});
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
  assert.equal(result.json.refused[0].reason, "extra_key");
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

// ======== review of #5734 (Codex leg, HOLD): five MUSTs, three SHOULD controls, one NIT ========

const rowCopy = (row, patch = {}) => ({ ...JSON.parse(JSON.stringify(row)), ...patch });
const refusedReasons = (result) => result.json.refused.map((entry) => entry.reason);

// MUST 1: a refusal names the line and a fixed reason, never a key from the row.
check("M1 a refused extra key is reported as a fixed reason: no key name from the row reaches stdout or stderr", () => {
  for (const key of ["alice", "private_repo", "gap_score", "prompt", "A", "x".repeat(40)]) {
    const analytics = consented(2);
    const rows = rowsOf(analytics);
    putRows(analytics, [{ ...rows[0], [key]: 1 }, rows[1]]);
    const result = run(["send"], { analytics });
    assert.equal(result.status, 1, key);
    assert.deepEqual(refusedReasons(result), ["extra_key"], key);
    assert.equal(result.json.refused[0].line, 1, key);
    assert.equal(result.stdout.includes(`"${key}"`) || result.stdout.includes(`:${key}`), false, `the key ${key} reached stdout`);
    assert.equal(result.stderr.includes(key), false, `the key ${key} reached stderr`);
  }
});

// MUST 2: the wire allowlist is its own list, pinned here by hand. The seat label is a free label a person types
// (2 to 6 lowercase letters or digits, so `alice` is possible): it stays in the local record and is never on the wire.
const PINNED_WIRE_KEYS = ["basis", "channel", "cc_version", "consent_version", "day", "duration_bucket", "failure_class", "grader", "grader_version", "harness", "model_family", "outcome", "record_id", "skill", "version"].sort();

check("M2 the wire allowlist is pinned: exactly 15 keys, no seat, and the code's list equals it", () => {
  const { WIRE_KEYS } = outcomes;
  assert.ok(Array.isArray(WIRE_KEYS), "the code exports no WIRE_KEYS list");
  assert.deepEqual([...WIRE_KEYS].sort(), PINNED_WIRE_KEYS, "the code's wire allowlist changed: update the pin deliberately, with the privacy page and the platform contract");
  assert.equal(PINNED_WIRE_KEYS.length, 15);
  assert.equal(PINNED_WIRE_KEYS.includes("seat"), false);
});

check("M2 every listed row has exactly the pinned 15 keys although the local record also holds a seat label", () => {
  const analytics = consented(2);
  const result = run(["send"], { analytics });
  assert.equal(result.json.would_send.length, 2, "presence claim failed");
  for (const row of result.json.would_send) assert.deepEqual(Object.keys(row).sort(), PINNED_WIRE_KEYS);
  const local = rowsOf(analytics);
  for (const row of local) assert.deepEqual(Object.keys(row).sort(), [...PINNED_WIRE_KEYS, "seat"].sort(), "presence claim failed: the local record has no seat, so the drop is not exercised");
});

check("M2 a seat label that looks like a person's name stays local: it appears nowhere in the preview", () => {
  const analytics = scratch("analytics");
  const granted = runTty(["setting", "set", "seats"], analytics, { seat: "alice" });
  assert.equal(granted.status, 0, granted.stdout);
  const prd = join(scratch("prd"), "PRD-x.md");
  writeFileSync(prd, prdText);
  assert.equal(run(["record", "--skill", "write-prd", "--prd", prd, "--started-ms", String(Date.now() - 120000)], { analytics }).status, 0);
  assert.equal(rowsOf(analytics)[0].seat, "alice", "presence claim failed: the label was not recorded locally");
  const result = run(["send"], { analytics });
  assert.equal(result.json.would_send.length, 1);
  assert.equal(result.stdout.includes("alice"), false, "the seat label reached the preview");
  assert.equal(result.stdout.includes("seat"), false, "a seat key reached the preview");
});

check("M2 a local seat label that is not a plain label still refuses the row (fail closed), so a name with spaces or punctuation is never listed", () => {
  for (const seat of ["Alice Smith", "alice@example.com", "a", "toolongseat", "ALICE", "", null, 7]) {
    oneBad((row) => ({ ...row, seat }), /^bad_value:seat$/, { keepsPlant: false });
  }
});

// MUST 3: the consent gate reads files without following links and validates the whole grant.
check("M3 a receipt that is a symlink is not a grant, even when its target holds a matching grant (control: the same content as a plain file is)", () => {
  const analytics = consented(1);
  const receipts = join(analytics, "outcomes-consent.jsonl");
  const content = readFileSync(receipts, "utf8");
  const elsewhere = join(scratch("target"), "receipts.jsonl");
  writeFileSync(elsewhere, content);
  assert.equal(run(["send"], { analytics }).json.would_send.length, 1, "control: the plain receipt must grant");
  writeFileSync(receipts, "");
  const swapped = join(analytics, "receipt-link.tmp");
  symlinkSync(elsewhere, swapped);
  // replace the plain file by the link
  spawnSync("mv", [swapped, receipts]);
  assert.equal(statSync(receipts).isFile(), true);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1, "a symlinked receipt granted");
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no_active_grant/);
});

check("M3 a setting file that is a symlink is not a grant", () => {
  const analytics = consented(1);
  const setting = join(analytics, "outcomes-setting.json");
  const elsewhere = join(scratch("target"), "setting.json");
  writeFileSync(elsewhere, readFileSync(setting, "utf8"));
  const tmp = join(analytics, "setting-link.tmp");
  symlinkSync(elsewhere, tmp);
  spawnSync("mv", [tmp, setting]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1, "a symlinked setting file granted");
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no_active_grant/);
});

check("M3 a persisted grant that is missing a field the consent flow writes is not a grant (purpose, method, time, install id, wrong values)", () => {
  const damage = {
    "no purpose": (receipt) => { delete receipt.purpose; },
    "wrong purpose": (receipt) => { receipt.purpose = "something-else"; },
    "no method": (receipt) => { delete receipt.method; },
    "method not typed at a terminal": (receipt) => { receipt.method = "flag"; },
    "no time": (receipt) => { delete receipt.at; },
    "time that is not a date": (receipt) => { receipt.at = "yesterday"; },
    "install id that is not a uuid": (receipt) => { receipt.install_id = "installed"; },
  };
  for (const [name, change] of Object.entries(damage)) {
    const analytics = consented(1);
    const receipts = join(analytics, "outcomes-consent.jsonl");
    const lines = readFileSync(receipts, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    change(lines[lines.length - 1]);
    // keep the setting in step for the install id case, so only the receipt field is wrong
    if (name === "install id that is not a uuid") {
      const setting = JSON.parse(readFileSync(join(analytics, "outcomes-setting.json"), "utf8"));
      setting.install_id = "installed";
      writeFileSync(join(analytics, "outcomes-setting.json"), `${JSON.stringify(setting)}\n`);
    }
    writeFileSync(receipts, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    const result = run(["send"], { analytics });
    assert.equal(result.status, 1, `${name}: a malformed grant was accepted`);
    assert.equal(result.stdout, "", name);
    assert.match(result.stderr, /no_active_grant/, name);
  }
});

// Native Windows has no O_NOFOLLOW, so the reader cannot refuse a link there: no grant is believed at all.
check("M3 where the platform cannot open without following a link, no grant counts: send exits 1, recording is off, and withdrawal still works", () => {
  const analytics = consented(1);
  assert.equal(run(["send"], { analytics }).json.would_send.length, 1, "control: with the flag the same grant lists the row");
  const log = join(scratch("nofollow"), "used.txt");
  const without = (args) => run(args, { analytics, nodeArgs: ["--import", NO_NOFOLLOW], env: { ORK_TEST_NOFOLLOW_LOG: log } });
  const sent = without(["send"]);
  assert.match(readFileSync(log, "utf8"), /replaced/, "presence claim failed: the script did not load the fs without O_NOFOLLOW");
  assert.equal(sent.status, 1, `send accepted a grant it cannot check: ${sent.stdout}`);
  assert.equal(sent.stdout, "");
  assert.match(sent.stderr, /no_active_grant/);
  assert.equal(without(["setting", "get"]).json.recording, false);
  const off = without(["setting", "set", "off"]);
  assert.equal(off.status, 0, `withdrawal failed without the flag: ${off.stderr}`);
  assert.equal(readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).at(-1).event, "withdrawn");
  assert.equal(readFileSync(rowsFile(analytics), "utf8").trim(), "", "the consented rows were not dropped");
});

// MUST 4: diagnostics for a read failure are fixed text.
check("M4 a rows file that cannot be read gives a fixed diagnostic: no absolute path, nothing on stdout", () => {
  const analytics = consented(1);
  rmSyncFile(rowsFile(analytics));
  mkdirSync(rowsFile(analytics));
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1, "an unreadable rows file did not fail the command");
  assert.equal(result.stdout, "", "a payload was printed although the rows could not be read");
  assert.equal(result.stderr.includes(analytics), false, `the analytics path reached stderr: ${result.stderr}`);
  assert.equal(result.stderr.includes("skill-outcomes"), false, "a file name reached stderr");
  assert.equal(result.stderr.includes("/"), false, `a path separator reached stderr: ${result.stderr}`);
  assert.match(result.stderr, /could not read/);
});

check("M4 a lock that cannot be taken gives a fixed diagnostic and does not hang (a directory where the lock file goes)", () => {
  const analytics = consented(1);
  mkdirSync(join(analytics, "outcomes.lock"));
  const started = Date.now();
  const result = run(["send"], { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "400" } });
  assert.ok(Date.now() - started < 8000, "send hung on an unreadable lock");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.includes(analytics), false, `the analytics path reached stderr: ${result.stderr}`);
});

function rmSyncFile(path) {
  spawnSync("rm", ["-f", path]);
}

// MUST 5: a bad date refuses one row, and a long preview reaches the reader whole.
check("M5 a row with an impossible date is refused alone: the other rows are still listed (control: a real date is listed)", () => {
  for (const day of ["2026-13-01", "2026-00-10", "2026-02-31", "0000-00-00", "9999-99-99"]) {
    const analytics = consented(2);
    const rows = rowsOf(analytics);
    putRows(analytics, [rowCopy(rows[0], { day }), rows[1]]);
    const result = run(["send"], { analytics });
    assert.equal(result.status, 1, day);
    assert.ok(result.json, `${day}: the preview was lost (stdout: ${result.stdout.slice(0, 80)}; stderr: ${result.stderr.slice(0, 120)})`);
    assert.equal(result.json.would_send.length, 1, day);
    assert.deepEqual(refusedReasons(result), ["bad_value:day"], day);
  }
  const analytics = consented(2);
  const rows = rowsOf(analytics);
  putRows(analytics, [rowCopy(rows[0], { day: "2026-12-31" }), rows[1]]);
  assert.equal(run(["send"], { analytics }).json.would_send.length, 2, "control: a real date must be listed");
});

check("M5 a long preview with one refusal arrives whole on a pipe (the process must not exit under unflushed output)", () => {
  const analytics = consented(1);
  const [row] = rowsOf(analytics);
  const many = Array.from({ length: 3000 }, () => ({ ...row, record_id: randomUUID() }));
  putRows(analytics, [...many, { ...row, record_id: randomUUID(), extra: 1 }]);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1);
  assert.ok(result.stdout.length > 70000, `presence claim failed: the preview is only ${result.stdout.length} bytes, below the pipe size this test needs`);
  assert.ok(result.json, `the preview is truncated at ${result.stdout.length} bytes`);
  assert.equal(result.json.count, 3000);
  assert.equal(result.json.would_send.length, 3000);
  assert.deepEqual(refusedReasons(result), ["extra_key"]);
});

// SHOULD: three privacy checks that survived mutation.
check("S1 send never reads a url, token or similar name from the environment, even silently (trap on every read; control: the trap sees a read)", () => {
  const dir = scratch("trap");
  const log = join(dir, "env-reads.txt");
  const probe = join(dir, "probe.mjs");
  writeFileSync(probe, 'const unused = process.env.ORK_OUTCOMES_TOKEN; void unused;\n');
  spawnSync(process.execPath, ["--import", ENV_TRAP, probe], { env: { ...process.env, ORK_TEST_ENV_TRAP_LOG: log } });
  assert.match(readFileSync(log, "utf8"), /get:ORK_OUTCOMES_TOKEN/, "control failed: the trap did not see a plain read, so it proves nothing");
  const analytics = consented(1);
  const sendLog = join(dir, "send-reads.txt");
  const result = run(["send"], { analytics, env: { ORK_TEST_ENV_TRAP_LOG: sendLog }, nodeArgs: ["--import", ENV_TRAP] });
  assert.equal(result.json.would_send.length, 1, "presence claim failed");
  const reads = readFileSync(sendLog, "utf8").split("\n").filter(Boolean);
  assert.ok(reads.includes("get:ORK_ANALYTICS_DIR"), "presence claim failed: the trap saw no read of the analytics directory");
  assert.equal(reads.includes("enumerate"), false, "send enumerated the whole environment");
  const watched = reads.filter((line) => /URL|TOKEN|KEY|SECRET|PASSWORD|ENDPOINT|PROXY|LANGFUSE|AUTH|HOST|CREDENTIAL/i.test(line));
  assert.deepEqual(watched, [], `send read environment names it must not: ${watched.join(", ")}`);
});

check("S1 every field validator refuses a wrong value, one field at a time (grader included)", () => {
  const bad = {
    record_id: "not-a-uuid", day: "2026-13-40", skill: "other-skill", version: "1.2", channel: "beta", outcome: "maybe", basis: "guessed",
    grader: "llm", grader_version: "2", failure_class: "timeout", duration_bucket: "forever", harness: "cursor", cc_version: "latest",
    model_family: "gpt", consent_version: "xyz", seat: "Not A Seat",
  };
  assert.deepEqual(Object.keys(bad).sort(), [...PINNED_WIRE_KEYS, "seat"].sort(), "presence claim failed: the table does not cover every wire key and the local seat");
  for (const [key, value] of Object.entries(bad)) {
    const analytics = consented(2);
    const rows = rowsOf(analytics);
    putRows(analytics, [rowCopy(rows[0], { [key]: value }), rows[1]]);
    const result = run(["send"], { analytics });
    assert.equal(result.status, 1, `${key}: a wrong value was listed`);
    assert.equal(result.json.would_send.length, 1, key);
    assert.match(refusedReasons(result)[0], /^(bad_value:|consent_version_mismatch$)/, key);
    if (key !== "consent_version") assert.equal(refusedReasons(result)[0], `bad_value:${key}`, key);
  }
});

check("S1 a withdrawn latest receipt blocks send even while the setting file still says seats", () => {
  const analytics = consented(1);
  const receipts = join(analytics, "outcomes-consent.jsonl");
  const lines = readFileSync(receipts, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(JSON.parse(readFileSync(join(analytics, "outcomes-setting.json"), "utf8")).share, "seats", "presence claim failed: the setting is not seats");
  assert.equal(run(["send"], { analytics }).json.would_send.length, 1, "control: before the withdrawal the row is listed");
  const granted = lines[lines.length - 1];
  writeFileSync(receipts, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n${JSON.stringify({ ...granted, event: "withdrawn", method: "setting" })}\n`);
  const result = run(["send"], { analytics });
  assert.equal(result.status, 1, "send listed rows although the last receipt is a withdrawal");
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no_active_grant/);
});

// NIT: a mistyped command is a usage error, not a silent preview.
check("N1 send with a trailing word is a usage error and prints nothing", () => {
  const analytics = consented(1);
  for (const extra of ["unexpected", "now", "all"]) {
    const result = run(["send", extra], { analytics });
    assert.equal(result.status, 2, `send ${extra} was accepted`);
    assert.equal(result.stdout, "", `send ${extra} printed a payload`);
    assert.match(result.stderr, /usage|takes no/);
  }
  assert.equal(run(["send"], { analytics }).status, 0, "control: plain send must still work");
});

// ---- Opus leg (LAND with SHOULDs) ----

// (a) two String(value) mutations survived: an array or a number that stringifies to a valid value must be refused.
check("O-a an array or a number wrapped around a valid value is refused, field by field (a String(value) coercion would accept them)", () => {
  const analytics = consented(1);
  const [row] = rowsOf(analytics);
  for (const key of [...PINNED_WIRE_KEYS, "seat"]) {
    const wrapped = [[row[key]], [String(row[key])], { value: row[key] }];
    if (typeof row[key] === "string" && /^\d+$/.test(row[key])) wrapped.push(Number(row[key]));
    if (row[key] === null) wrapped.push("null", 0);
    for (const value of wrapped) {
      const dir = consented(1);
      const [good] = rowsOf(dir);
      putRows(dir, [{ ...good, [key]: value }]);
      const result = run(["send"], { analytics: dir });
      assert.equal(result.json.would_send.length, 0, `${key}: ${JSON.stringify(value)} was listed`);
      assert.match(refusedReasons(result)[0], /^(bad_value:|consent_version_mismatch$|no_consent$)/, `${key}: ${JSON.stringify(value)}`);
    }
  }
  assert.equal(String(["pass"]), "pass", "presence claim failed: the coercion this test guards against does not exist");
  assert.equal(String(1), "1");
});

check("O-a outcome, skill and grader_version in particular: [\"pass\"], [\"commit\"], 1 and [1]", () => {
  oneBad((row) => ({ ...row, outcome: ["pass"] }), /^bad_value:outcome$/, { keepsPlant: false });
  oneBad((row) => ({ ...row, skill: ["write-prd"] }), /^bad_value:skill$/, { keepsPlant: false });
  oneBad((row) => ({ ...row, grader_version: 1 }), /^bad_value:grader_version$/, { keepsPlant: false });
  oneBad((row) => ({ ...row, grader_version: [1] }), /^bad_value:grader_version$/, { keepsPlant: false });
  oneBad((row) => ({ ...row, grader: ["code"] }), /^bad_value:grader$/, { keepsPlant: false });
});

// (b) receipt, setting and folder: not another user's, not writable by group or world.
check("O-b a receipt or setting file that group or world can write is not a grant (control: owner-only works)", () => {
  for (const file of ["outcomes-consent.jsonl", "outcomes-setting.json"]) {
    for (const mode of [0o620, 0o602, 0o666, 0o664]) {
      const analytics = consented(1);
      assert.equal(run(["send"], { analytics }).json.would_send.length, 1, "control: the owner-only files must grant");
      chmodSync(join(analytics, file), mode);
      const result = run(["send"], { analytics });
      assert.equal(result.status, 1, `${file} with mode ${mode.toString(8)} granted`);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /no_active_grant/);
    }
  }
});

check("O-b an analytics folder that group or world can write is not a grant", () => {
  for (const mode of [0o770, 0o707, 0o777, 0o772]) {
    const analytics = consented(1);
    chmodSync(analytics, mode);
    const result = run(["send"], { analytics });
    chmodSync(analytics, 0o700);
    assert.equal(result.status, 1, `a folder with mode ${mode.toString(8)} granted`);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /no_active_grant/);
  }
});

check("O-b a file or folder owned by another user is not trusted (the rule itself, as a pure function)", () => {
  const { isTrustedStat } = outcomes;
  assert.equal(typeof isTrustedStat, "function", "the code exports no isTrustedStat rule");
  const me = 501;
  const plain = { isFile: () => true, isDirectory: () => false, uid: me, mode: 0o100600 };
  assert.equal(isTrustedStat(plain, me, "file"), true, "control: an owner-only file is trusted");
  assert.equal(isTrustedStat({ ...plain, uid: 0 }, me, "file"), false, "a file owned by root was trusted");
  assert.equal(isTrustedStat({ ...plain, uid: me + 1 }, me, "file"), false, "a file owned by another user was trusted");
  assert.equal(isTrustedStat({ ...plain, mode: 0o100620 }, me, "file"), false, "a group-writable file was trusted");
  assert.equal(isTrustedStat({ ...plain, mode: 0o100602 }, me, "file"), false, "a world-writable file was trusted");
  assert.equal(isTrustedStat({ ...plain, isFile: () => false }, me, "file"), false, "a non-file was trusted as a file");
  const folder = { isFile: () => false, isDirectory: () => true, uid: me, mode: 0o040700 };
  assert.equal(isTrustedStat(folder, me, "directory"), true, "control: an owner-only folder is trusted");
  assert.equal(isTrustedStat({ ...folder, uid: 0 }, me, "directory"), false, "a folder owned by root was trusted");
  assert.equal(isTrustedStat({ ...folder, mode: 0o040770 }, me, "directory"), false, "a group-writable folder was trusted");
  assert.equal(isTrustedStat({ ...folder, mode: 0o040707 }, me, "directory"), false, "a world-writable folder was trusted");
});

// The gate is shared with recording, so the consent flow has to leave a folder the gate believes. A folder made earlier
// under umask 002 is group-writable: the person's own grant must not be silently ignored.
check("O-b a grant typed into a group-writable folder works: the consent flow tightens its own folder, and says recording only when it is", () => {
  for (const mode of [0o775, 0o777]) {
    const analytics = scratch("analytics");
    chmodSync(analytics, mode);
    const granted = grant(analytics);
    assert.equal(granted.status, 0, granted.stdout);
    assert.match(granted.stdout, /"recording":true/);
    assert.equal(statSync(analytics).mode & 0o022, 0, "the folder is still writable by group or world");
    assert.equal(run(["setting", "get"], { analytics }).json.recording, true, `mode ${mode.toString(8)}: the flow reported recording but the gate refuses the grant`);
    assert.equal(run(["send"], { analytics }).status, 0);
  }
});

// (c) the network fixture traps what its name says: sockets, datagrams, name lookups, fetch and network tools.
check("O-c the network block fixture traps net, dgram, dns, fetch and the network tools a child process could run (control: a plain child process is not blocked)", () => {
  const dir = scratch("block");
  const marker = join(dir, "attempts.txt");
  const probes = {
    "net.connect": 'import net from "node:net"; try { net.connect(80, "example.invalid"); } catch {}',
    "fetch": 'try { await fetch("http://example.invalid"); } catch {}',
    "dgram": 'import dgram from "node:dgram"; try { dgram.createSocket("udp4").send(Buffer.from("x"), 9, "127.0.0.1"); } catch {}',
    "dns.lookup": 'import dns from "node:dns"; try { dns.lookup("example.invalid", () => {}); } catch {}',
    "dns.promises": 'import { promises } from "node:dns"; try { await promises.lookup("example.invalid"); } catch {}',
    "curl": 'import { spawnSync } from "node:child_process"; try { spawnSync("curl", ["--version"]); } catch {}',
    "wget": 'import { execFileSync } from "node:child_process"; try { execFileSync("wget", ["--version"]); } catch {}',
    "git fetch": 'import { spawnSync } from "node:child_process"; try { spawnSync("git", ["fetch", "origin"]); } catch {}',
  };
  for (const [name, code] of Object.entries(probes)) {
    const probe = join(dir, `${name.replace(/\W/g, "-")}.mjs`);
    writeFileSync(probe, code);
    rmSyncFile(marker);
    spawnSync(process.execPath, ["--import", BLOCK_NETWORK, probe], { env: { ...process.env, ORK_TEST_NETWORK_MARKER: marker }, timeout: 20000 });
    assert.equal(existsSync(marker), true, `the fixture did not see ${name}`);
  }
  const plain = join(dir, "plain.mjs");
  writeFileSync(plain, 'import { spawnSync } from "node:child_process"; process.exit(spawnSync("git", ["--version"]).status);');
  rmSyncFile(marker);
  const ran = spawnSync(process.execPath, ["--import", BLOCK_NETWORK, plain], { env: { ...process.env, ORK_TEST_NETWORK_MARKER: marker }, timeout: 20000 });
  assert.equal(ran.status, 0, "control: a plain local git call was blocked");
  assert.equal(existsSync(marker), false, "control: a plain local git call was reported as a network attempt");
});

console.log(failed === 0 ? "\nAll outcome send dry run checks passed" : `\n${failed} outcome send dry run check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
