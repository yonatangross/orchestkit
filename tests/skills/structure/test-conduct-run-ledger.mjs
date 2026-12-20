#!/usr/bin/env node
// Behaviour of src/skills/conduct/scripts/run-ledger.mjs, the one run-keyed handler
// /ork:conduct routes inbox reports, completion notices and beats through. Every
// scenario reloads the ledger from the same backing store after a fault, and the
// final check asserts exactly one completion (ack) and one host effect per run.
//
// Run: node tests/skills/structure/test-conduct-run-ledger.mjs

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.ORK_TEST_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { Ledger, handle, TERMINAL, fileIo } = await import(pathToFileURL(join(ROOT, 'src/skills/conduct/scripts/run-ledger.mjs')).href);

let pass = 0;
let fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log(`  ok   ${name}`); } catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message.split('\n')[0]}`); }
}

// In-memory durable store. failOn(n): the n-th append from now throws (nothing written).
// tornOn(n): the n-th append writes half a line, then throws (a crash mid-write).
function store() {
  let data = '';
  let countdown = null;
  let torn = false;
  return {
    io: {
      read: () => data,
      append: (_p, line) => {
        if (countdown !== null && --countdown === 0) {
          countdown = null;
          if (torn) { data += line.slice(0, Math.floor(line.length / 2)); torn = false; }
          throw new Error('disk write failed');
        }
        data += line;
      },
    },
    failOn(n) { countdown = n; torn = false; },
    tornOn(n) { countdown = n; torn = true; },
  };
}

// Fake host: the authoritative run record, the report, and effects keyed by idempotency key.
function host(runs) {
  const effects = new Map();
  const faults = { status: 0, report: 0, actBefore: 0, actAfter: 0, verify: 0 };
  return {
    effects, faults,
    status(run) { if (faults.status && faults.status--) throw new Error('host status unreadable'); return { ...runs[run], run }; },
    report(run) { if (faults.report && faults.report--) throw new Error('host report unreadable'); const t = runs[run].text; return t == null ? null : { text: t }; },
    effectExists(key) { if (faults.verify && faults.verify--) throw new Error('host lookup failed'); return effects.has(key); },
    act(action, key) {
      if (faults.actBefore && faults.actBefore--) throw new Error('act failed before effect');
      effects.set(key, (effects.get(key) ?? 0) + 1);
      if (faults.actAfter && faults.actAfter--) throw new Error('crashed after effect');
      return { key };
    },
  };
}

const decide = ({ outcome, output }) => (
  output.state === 'absent' ? { kind: 'recover', owner: 'conductor' }
    : outcome === 'succeeded' ? { kind: 'fold' } : { kind: 'rebrief' }
);
const acks = (ledger, run) => ledger.records().filter((r) => r.kind === 'ack' && r.run === run).length;
const oneEach = (ledger, h, run) => {
  assert.equal(acks(ledger, run), 1, `${run}: ${acks(ledger, run)} acks`);
  const mine = [...h.effects].filter(([k]) => k.startsWith(`${run}:`));
  assert.equal(mine.length, 1, `${run}: ${mine.length} distinct effects`);
  assert.equal(mine[0][1], 1, `${run}: effect performed ${mine[0][1]} times`);
};

test('the five terminal outcomes are exactly succeeded, failed, cancelled, timed_out, crashed', () => {
  assert.deepEqual(TERMINAL, ['succeeded', 'failed', 'cancelled', 'timed_out', 'crashed']);
});

test('each terminal outcome is handled once, with one effect, and the event records the outcome', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const runs = Object.fromEntries(TERMINAL.map((o, i) => [`r-${o}`, { state: o, ordinal: i + 1, text: `report of ${o}` }]));
  const h = host(runs);
  for (const o of TERMINAL) {
    const r = handle(L, `r-${o}`, h, decide);
    assert.equal(r.result, 'handled'); assert.equal(r.outcome, o);
    oneEach(L, h, `r-${o}`);
  }
});

test('running and idle are a wake-up only: nothing is recorded', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const h = host({ a: { state: 'running', ordinal: 1, text: null }, b: { state: 'idle', ordinal: 2, text: 'partial' } });
  assert.equal(handle(L, 'a', h, decide).result, 'wake');
  assert.equal(handle(L, 'b', h, decide).result, 'wake');
  assert.equal(L.records().length, 0); assert.equal(h.effects.size, 0);
});

test('the full report is kept, never truncated', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const text = 'x'.repeat(5000);
  handle(L, 'a', host({ a: { state: 'succeeded', ordinal: 1, text } }), decide);
  assert.equal(L.state('a').event.output.text.length, 5000);
});

test('no output: recorded as absent with host evidence, and the action must name a recovery owner', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const h = host({ a: { state: 'crashed', ordinal: 1, text: null, exit: 137 } });
  assert.throws(() => handle(L, 'a', h, () => ({ kind: 'rebrief' })), /recovery owner/);
  assert.equal(h.effects.size, 0);
  const r = handle(L, 'a', h, decide);
  assert.equal(r.result, 'handled'); assert.equal(r.action.owner, 'conductor');
  const ev = L.state('a').event;
  assert.equal(ev.output.state, 'absent'); assert.equal(ev.evidence.exit, 137);
  oneEach(L, h, 'a');
});

test('report read unavailable is a retry, not "no output": nothing recorded until it reads', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const h = host({ a: { state: 'failed', ordinal: 1, text: 'why it failed' } });
  h.faults.report = 1;
  const r = handle(L, 'a', h, decide);
  assert.equal(r.result, 'retry'); assert.equal(r.step, 'report-read');
  assert.equal(L.records().length, 0);
  assert.equal(handle(L, 'a', h, decide).result, 'handled');
  assert.equal(L.state('a').event.output.state, 'present');
  oneEach(L, h, 'a');
});

test('status read failure is a retry with no progress recorded', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const h = host({ a: { state: 'succeeded', ordinal: 1, text: 'ok' } });
  h.faults.status = 1;
  assert.equal(handle(L, 'a', h, decide).step, 'status-read');
  assert.equal(L.records().length, 0);
  assert.equal(handle(L, 'a', h, decide).result, 'handled');
  oneEach(L, h, 'a');
});

test('duplicate delivery (notice, inbox, beat) gives one completion and one effect', () => {
  const s = store(); const L = new Ledger('m', s.io);
  const h = host({ a: { state: 'succeeded', ordinal: 1, text: 'ok' } });
  const results = ['notice', 'inbox', 'beat'].map(() => handle(new Ledger('m', s.io), 'a', h, decide).result);
  assert.deepEqual(results, ['handled', 'duplicate', 'duplicate']);
  oneEach(L, h, 'a');
});

for (const [step, n] of [['event-write', 1], ['intent-write', 2], ['effect-write', 3], ['ack-write', 4]]) {
  test(`failed ${step} is retryable; after reload the run completes with one effect`, () => {
    const s = store();
    const h = host({ a: { state: 'timed_out', ordinal: 1, text: 'hit the budget' } });
    s.failOn(n);
    const r = handle(new Ledger('m', s.io), 'a', h, decide);
    assert.equal(r.result, 'retry'); assert.equal(r.step, step);
    if (step === 'event-write' || step === 'intent-write') assert.equal(h.effects.size, 0, 'acted before its intent was durable');
    const L = new Ledger('m', s.io); // state reloaded
    assert.equal(handle(L, 'a', h, decide).result, 'handled');
    oneEach(L, h, 'a');
  });
}

test('interruption before the effect (act fails): reload, act once', () => {
  const s = store();
  const h = host({ a: { state: 'failed', ordinal: 1, text: 'x' } });
  h.faults.actBefore = 1;
  assert.equal(handle(new Ledger('m', s.io), 'a', h, decide).step, 'act');
  const L = new Ledger('m', s.io);
  assert.equal(L.state('a').intent.key, 'a:rebrief');
  assert.equal(handle(L, 'a', h, decide).result, 'handled');
  oneEach(L, h, 'a');
});

test('interruption after the effect, before it is recorded: reload verifies on the host, no second re-brief', () => {
  const s = store();
  const h = host({ a: { state: 'failed', ordinal: 1, text: 'x' } });
  h.faults.actAfter = 1;
  assert.equal(handle(new Ledger('m', s.io), 'a', h, decide).result, 'retry');
  const L = new Ledger('m', s.io);
  assert.equal(handle(L, 'a', h, decide).result, 'handled');
  assert.equal(L.state('a').effect.verified, true);
  oneEach(L, h, 'a');
});

test('a torn effect line (crash mid-write) counts as unwritten; verify path avoids a second effect', () => {
  const s = store();
  const h = host({ a: { state: 'cancelled', ordinal: 1, text: 'stopped' } });
  s.tornOn(3);
  assert.equal(handle(new Ledger('m', s.io), 'a', h, decide).step, 'effect-write');
  const L = new Ledger('m', s.io);
  assert.equal(L.state('a').effect, null);
  assert.equal(handle(L, 'a', h, decide).result, 'handled');
  oneEach(L, h, 'a');
});

test('host lookup failure during verify is a retry, never a blind re-act', () => {
  const s = store();
  const h = host({ a: { state: 'failed', ordinal: 1, text: 'x' } });
  h.faults.actAfter = 1;
  handle(new Ledger('m', s.io), 'a', h, decide);
  h.faults.verify = 1;
  assert.equal(handle(new Ledger('m', s.io), 'a', h, decide).step, 'effect-verify');
  assert.equal(h.effects.get('a:rebrief'), 1);
  const L = new Ledger('m', s.io);
  assert.equal(handle(L, 'a', h, decide).result, 'handled');
  oneEach(L, h, 'a');
});

test('host lists runs newest first [2, 1]: pending replays oldest first, and a crash after run 2 keeps run 1', () => {
  const s = store();
  const runs = { 'run-2': { state: 'succeeded', ordinal: 2, text: 'b' }, 'run-1': { state: 'succeeded', ordinal: 1, text: 'a' } };
  const h = host(runs);
  // Watcher side: save each finished run as a pending event, in the order the host lists them.
  const W = new Ledger('m', s.io);
  for (const run of ['run-2', 'run-1']) W.append('event', run, { outcome: 'succeeded', ordinal: runs[run].ordinal, output: { state: 'present', text: runs[run].text }, evidence: runs[run] });
  assert.deepEqual(W.pending().map((r) => r.run), ['run-1', 'run-2']);
  // A conductor that wrongly takes run 2 first and then crashes: run 1 is still pending.
  handle(W, 'run-2', h, decide);
  const L = new Ledger('m', s.io);
  assert.deepEqual(L.pending().map((r) => r.run), ['run-1']);
  assert.equal(handle(L, 'run-1', h, decide).result, 'handled');
  assert.deepEqual(L.pending(), []);
  oneEach(L, h, 'run-1'); oneEach(L, h, 'run-2');
});

test('watcher restart replays unacked events until acked; the receiver dedupes', () => {
  const s = store();
  const h = host({ a: { state: 'succeeded', ordinal: 1, text: 'ok' } });
  new Ledger('m', s.io).append('event', 'a', { outcome: 'succeeded', ordinal: 1, output: { state: 'present', text: 'ok' }, evidence: {} });
  // Delivered twice (before and after a watcher restart), handled once.
  const delivered = [new Ledger('m', s.io).pending(), new Ledger('m', s.io).pending()].flat().map((r) => r.run);
  assert.deepEqual(delivered, ['a', 'a']);
  const results = delivered.map((run) => handle(new Ledger('m', s.io), run, h, decide).result);
  assert.deepEqual(results, ['handled', 'duplicate']);
  assert.deepEqual(new Ledger('m', s.io).pending(), []);
  oneEach(new Ledger('m', s.io), h, 'a');
});

test('the real file store fsyncs records and replays them in a fresh Ledger', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'ork-run-ledger-')), 'runs.jsonl');
  const h = host({ a: { state: 'succeeded', ordinal: 1, text: 'ok' } });
  assert.equal(handle(new Ledger(path, fileIo), 'a', h, decide).result, 'handled');
  assert.equal(readFileSync(path, 'utf8').trim().split('\n').length, 4);
  assert.equal(handle(new Ledger(path, fileIo), 'a', h, decide).result, 'duplicate');
});

console.log(`\nconduct run ledger: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
