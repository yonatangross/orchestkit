#!/usr/bin/env node
// Conductors missed finished lanes for 30 minutes and longer: the beat ran on a
// CronCreate timer (fires only while the session is idle), its prompt carried a
// hand-typed lane list, and the read helper showed only lanes changed since the
// last call, truncated. This pins the guidance that replaces that:
//   - /ork:conduct makes completion an event (subscribe at launch, one Monitor
//     watcher over the host's run list, timer only as a heartbeat with no lane
//     list) and reads every finished lane in full;
//   - chain-patterns no longer claims an ork Notification hook surfaces
//     agent_completed (removed in #5665) and warns against cron for completion;
//   - the watcher re-arms on Monitor expiry and dedupes by run id in a seen file;
//   - each beat reconciles runs id by id against the lane's Handled runs (no
//     single cursor), oldest first, so a host listing runs [2, 1] cannot hide
//     run 1 after an interruption, and a
//     re-briefed lane that finishes again is not hidden by an earlier action;
//   - the STATE template records each lane's completion signal, and the
//     /ork:memory resume parser still reads the widened In flight table.
//
// Run: node tests/skills/structure/test-conduct-completion-events.mjs
// ORK_TEST_ROOT=<tree> runs it against another checkout (used to prove it fails
// on the pre-fix text).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.ORK_TEST_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const failures = [];
const need = (cond, msg) => { if (!cond) failures.push(msg); };

const skill = read('src/skills/conduct/SKILL.md');
const method = read('src/skills/conduct/references/method.md');
const state = read('src/skills/conduct/references/templates/STATE.md');
const chain = read('src/skills/chain-patterns/SKILL.md');
const cron = read('src/skills/chain-patterns/references/cron-monitoring.md');
const doctor = read('src/skills/doctor/references/version-compatibility.md');
const hooks = JSON.parse(read('src/hooks/hooks.json'));

// 1. conduct: completion is an event.
const sec = skill.split('### Completion is an event, not a beat')[1]?.split(/\n### /)[0] ?? '';
need(sec.length > 0, 'conduct SKILL.md: no "Completion is an event, not a beat" section');
need(/notify-on-completion/.test(sec), 'conduct: launch must subscribe via the launch tool\'s notify-on-completion option');
need(/`notify_when_idle` subscription/.test(sec), 'conduct: peer sessions subscribe with notify_when_idle');
need(/`Monitor`/.test(sec) && /keyed on the run id/.test(sec), 'conduct: fallback is one Monitor watcher keyed on run id');
need(/Never hand it, or a timer prompt, a list of lanes/.test(sec), 'conduct: forbids a hand-typed lane list');
need(/in full/.test(sec) && /never the first N characters/.test(sec), 'conduct: finished lanes are read in full, not truncated');
need(/fire only while your session is idle/.test(sec), 'conduct: states that cron and /loop fire only when idle');
need(/Completion signal column/.test(sec), 'conduct: launch records the signal in the In flight row');
need(/\*\*Completion is an event\.\*\*/.test(skill), 'conduct: rules list lacks "Completion is an event"');

// 1b. the watcher expires: re-arm, recover, dedupe durably by run id.
need(/It expires; re-arm it/.test(sec) && /5 minutes by default, 30 at most/.test(sec), 'conduct: Monitor watch deadline and re-arm on expiry not stated');
need(/interruption or a session restart/.test(sec), 'conduct: no re-arm after interruption or session restart');
need(/seen file in `<WORK>`/.test(sec) && /skips ids already in it/.test(sec), 'conduct: no durable seen file dedupe by run id across re-arms');
need(/runs that finished while no watch was live/.test(sec), 'conduct: re-armed watcher must report runs that ended in the gap');
need(/re-arm it on the expiry notice/.test(method), 'method.md: watcher expiry and re-arm not stated');

// 1c. a later run of a re-briefed lane is not hidden by an earlier action.
need(/subscribe again on every re-brief/.test(sec), 'conduct: launch notices are first run only; must resubscribe on re-brief');
need(/Reconcile each lane's runs against its Handled runs in the In flight row, run id by run id/.test(skill), 'conduct beat: no id-by-id reconciliation against Handled runs');
need(/Never keep a single "last handled" cursor/.test(skill), 'conduct beat: does not forbid a single last-handled cursor');
need(/oldest first by the host's run ordinal/.test(skill), 'conduct beat: unhandled runs not taken oldest first by host ordinal');
need(/even when the row already records an action for another run/.test(skill), 'conduct beat: an action on one run must not hide another run');
need(/Reconcile each lane's runs against its Handled runs in the In flight row, run id by run id/.test(method), 'method.md beat: no id-by-id reconciliation against Handled runs');
need(/Never keep a single "last handled" cursor/.test(method) && /oldest first by the host's run ordinal/.test(method), 'method.md beat: cursor not forbidden or order not oldest first');
need(!/Last handled run/.test(skill + method + state), 'conduct: a Last handled run cursor is still described');
need(/subscribe again on every re-brief/.test(method), 'method.md: no resubscribe on re-brief');

// 2. conduct beat: no "changed since last beat" filter.
need(/not only the ones that changed since the last beat/.test(skill), 'conduct beat step 2: must list every lane, not only changed ones');
need(/not only those that changed since the last beat/.test(method), 'method.md beat step 2: must list every lane, not only changed ones');
need(!/or on a timer \(every 30 minutes is a good start\)/.test(method), 'method.md: still makes a 30 minute timer a primary beat trigger');
need(/Completion is an event, not a beat/.test(method), 'method.md: section 6 lacks the completion-event rule');

// 3. STATE template carries the signal; the resume parser still reads it.
const header = state.split('\n').find((l) => l.startsWith('| Job id'));
need(/\| Completion signal \|/.test(header || ''), 'STATE template: In flight has no Completion signal column');
need(/\| Handled runs \|/.test(header || ''), 'STATE template: In flight has no Handled runs column');
need(/seen file path/.test(state), 'STATE template: Timers does not record the watcher seen file and re-arm');
const handoff = await import(pathToFileURL(join(ROOT, 'src/skills/memory/scripts/handoff.mjs')).href);
const sha = 'c'.repeat(40);
const sample = ['## In flight', header,
  `|${'---|'.repeat(header.split('|').length - 2)}`,
  `| j-1 | lane-1 | feat/x | ${sha} | running | \`git ls-remote\` | notify on launch | run-41, run-42 | wait |`,
  '', '## Waiting on the operator', ''].join('\n');
const rows = handoff.parseInFlight(sample);
need(rows.length === 1 && rows[0].branch === 'feat/x' && rows[0].sha === sha,
  `memory resume parseInFlight cannot read the widened table: ${JSON.stringify(rows)}`);

// 3b. Restart regression: the host lists runs newest first ([2, 1]); the
// conductor handles run 2, then is interrupted before run 1. The next beat
// must still find run 1. A single cursor (the rule this replaced) loses it;
// the documented id-by-id Handled runs list keeps it, and oldest-first order
// means the interrupted beat would have taken run 1 first anyway.
{
  const hostRuns = [{ id: 'run-2', ordinal: 2 }, { id: 'run-1', ordinal: 1 }];
  // Cursor model: handle in host order, record the id as "last handled".
  const cursorAfterInterrupt = hostRuns[0].ordinal; // handled run 2, then stopped
  const cursorUnhandled = hostRuns.filter((r) => r.ordinal > cursorAfterInterrupt).map((r) => r.id);
  need(cursorUnhandled.length === 0, 'regression model: a cursor should lose run 1 (sanity check of the case itself)');
  // Documented model: Handled runs is a set of ids; take unhandled oldest first.
  const handled = new Set(['run-2']); // the same interruption
  const unhandled = hostRuns.filter((r) => !handled.has(r.id)).sort((a, b) => a.ordinal - b.ordinal).map((r) => r.id);
  need(JSON.stringify(unhandled) === '["run-1"]', `restart regression: next beat must find run-1, got ${JSON.stringify(unhandled)}`);
  // Oldest first from a clean start: run 1 is taken before run 2.
  const order = [...hostRuns].sort((a, b) => a.ordinal - b.ordinal).map((r) => r.id);
  need(order[0] === 'run-1', 'restart regression: oldest-first order must start at run-1');
  // The skill text must carry the rule the model checks.
  need(/hides that run forever after an interruption/.test(skill) && /one returned `\[2, 1\]`/.test(method),
    'conduct and method.md must name the newest-first interruption case');
}

// 4. chain-patterns and doctor: no false claim of an ork completion hook.
need(!('Notification' in hooks.hooks), 'hooks.json registers Notification again: update chain-patterns and this test');
need(!/ork's notification hooks surface both/.test(chain), 'chain-patterns: still claims ork notification hooks surface agent_completed');
need(/Not for learning that delegated work finished/.test(chain), 'chain-patterns Pattern 5: no warning against cron for completion');
need(/## When NOT to use cron/.test(cron), 'cron-monitoring.md: no "When NOT to use cron" section');
need(!/\*\*Adopted:\*\* ork's `notification\//.test(doctor), 'doctor version-compatibility: still says ork adopted Notification agent events');
need(/fires only while agent view is open in a terminal/.test(doctor), 'doctor: agent_completed needs an open agent view, not stated');

for (const f of failures) console.log(`FAIL ${f}`);
if (failures.length) process.exit(1);
console.log('PASS conduct completion events: subscribe at launch, watcher fallback, full reads, no lane list, no stale hook claim');
