#!/usr/bin/env node
// run-ledger.mjs: one run-keyed handler for every way a finished lane reaches the
// conductor (inbox report, completion notice, beat). The ledger is an append-only
// JSON lines file in <WORK>; every step is a record written and fsynced BEFORE the
// next step starts, so a crash at any point leaves a state the next call can finish:
//
//   event   the run reached a terminal outcome (pending until acked)
//   intent  the action chosen for it, with an idempotency key, written before acting
//   effect  the action happened (performed now, or verified on the host after a crash)
//   ack     the run is handled; later deliveries of it are duplicates
//
// A failed host read or ledger write is a retryable error: nothing is recorded for
// that step, and the next call starts from the last record that did land.
//
// CLI (for a conductor acting by hand; `handle` is the same steps for a scripted host):
//   node run-ledger.mjs pending <ledger>                 runs with an event and no ack, oldest first
//   node run-ledger.mjs next <ledger> <run>              what to do next for one run
//   node run-ledger.mjs record <ledger> <kind> <run> [json]

import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The five terminal outcomes. Anything else (running, idle, queued) is a wake-up, never a finish. */
export const TERMINAL = ['succeeded', 'failed', 'cancelled', 'timed_out', 'crashed'];

export const fileIo = {
  read(path) {
    try { return readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
  },
  append(path, line) {
    const fd = openSync(path, 'a');
    try { writeSync(fd, line); fsyncSync(fd); } finally { closeSync(fd); }
  },
};

export class Ledger {
  constructor(path, io = fileIo) { this.path = path; this.io = io; }

  /** Replay the file. A torn or unparseable line (a crash mid-write) counts as not written. */
  records() {
    const out = [];
    for (const line of this.io.read(this.path).split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (r && r.run && r.kind) out.push(r); } catch { /* torn write */ }
    }
    return out;
  }

  state(run) {
    const s = { event: null, intent: null, effect: null, ack: null };
    for (const r of this.records()) if (r.run === run && r.kind in s && !s[r.kind]) s[r.kind] = r;
    return s;
  }

  append(kind, run, data = {}) {
    const rec = { kind, run, at: new Date().toISOString(), ...data };
    this.io.append(this.path, `${JSON.stringify(rec)}\n`);
    return rec;
  }

  /** Events with no ack, oldest first by host ordinal. A watcher replays these until acked. */
  pending() {
    const recs = this.records();
    const acked = new Set(recs.filter((r) => r.kind === 'ack').map((r) => r.run));
    const seen = new Set();
    return recs
      .filter((r) => r.kind === 'event' && !acked.has(r.run) && !seen.has(r.run) && seen.add(r.run))
      .sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  }
}

const retry = (step, error) => ({ result: 'retry', step, error: String(error?.message ?? error) });

/**
 * Handle one run. host: { status(run), report(run), effectExists(key), act(action, key) }.
 *   status(run)   -> { state, ordinal, ...evidence } from the host's own run record (throws if unreadable)
 *   report(run)   -> { text } or null when the host says the run left no output (throws if unreadable)
 *   effectExists  -> true when the host already shows the effect for this idempotency key
 *   act           -> performs the action, passing the key to the host when it accepts one
 * decide({ run, outcome, output, evidence }) -> { kind, owner? }; owner is required when output is absent.
 * Returns { result: 'duplicate' | 'wake' | 'retry' | 'handled', ... }.
 */
export function handle(ledger, run, host, decide) {
  let s;
  try { s = { ...ledger.state(run) }; } catch (e) { return retry('ledger-read', e); }
  if (s.ack) return { result: 'duplicate', run };

  let outcome = s.event?.outcome;
  let output = s.event?.output;
  let evidence = s.event?.evidence;
  if (!s.event) {
    let st;
    try { st = host.status(run); } catch (e) { return retry('status-read', e); }
    if (!st || !TERMINAL.includes(st.state)) return { result: 'wake', run, state: st?.state ?? 'unknown' };
    let rep;
    try { rep = host.report(run); } catch (e) { return retry('report-read', e); } // unavailable, not "no output"
    outcome = st.state;
    evidence = st;
    output = rep && typeof rep.text === 'string' && rep.text.length > 0
      ? { state: 'present', text: rep.text }
      : { state: 'absent' };
    try { s.event = ledger.append('event', run, { outcome, ordinal: st.ordinal, output, evidence }); } catch (e) { return retry('event-write', e); }
  }

  let action = s.intent?.action;
  if (!action) {
    action = decide({ run, outcome, output, evidence });
    if (output.state === 'absent' && !action.owner) throw new Error(`run ${run}: no output, so the action must name a recovery owner`);
  }
  const key = `${run}:${action.kind}`;

  if (!s.effect) {
    if (s.intent) {
      let exists;
      try { exists = host.effectExists(key); } catch (e) { return retry('effect-verify', e); }
      if (exists) {
        try { s.effect = ledger.append('effect', run, { key, verified: true }); } catch (e) { return retry('effect-write', e); }
      }
    } else {
      try { s.intent = ledger.append('intent', run, { key, action }); } catch (e) { return retry('intent-write', e); }
    }
    if (!s.effect) {
      let ev;
      try { ev = host.act(action, key); } catch (e) { return retry('act', e); }
      try { s.effect = ledger.append('effect', run, { key, evidence: ev ?? null }); } catch (e) { return retry('effect-write', e); }
    }
  }

  try { ledger.append('ack', run, { outcome }); } catch (e) { return retry('ack-write', e); }
  return { result: 'handled', run, outcome, action, key };
}

function next(ledger, run) {
  const s = ledger.state(run);
  if (s.ack) return 'acked: a duplicate delivery, ignore it';
  if (!s.event) return 'no event: read the run status; act only on succeeded, failed, cancelled, timed_out or crashed';
  if (s.effect) return 'effect recorded: record the ack';
  if (s.intent) return `intent without effect: check the host for ${s.intent.key} before acting again; record effect if it exists`;
  return 'event pending: decide the action, record intent, then act';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, path, ...rest] = process.argv.slice(2);
  const ledger = path ? new Ledger(path) : null;
  if (cmd === 'pending' && ledger) {
    for (const r of ledger.pending()) console.log(JSON.stringify({ run: r.run, outcome: r.outcome, output: r.output?.state }));
  } else if (cmd === 'next' && ledger && rest[0]) {
    console.log(next(ledger, rest[0]));
  } else if (cmd === 'record' && ledger && ['event', 'intent', 'effect', 'ack'].includes(rest[0]) && rest[1]) {
    const data = rest[2] ? JSON.parse(rest[2]) : {};
    if (rest[0] === 'event' && !TERMINAL.includes(data.outcome)) { console.error(`outcome must be one of ${TERMINAL.join(', ')}`); process.exit(2); }
    console.log(JSON.stringify(ledger.append(rest[0], rest[1], data)));
  } else {
    console.error('usage: run-ledger.mjs pending <ledger> | next <ledger> <run> | record <ledger> <event|intent|effect|ack> <run> [json]');
    process.exit(2);
  }
}
