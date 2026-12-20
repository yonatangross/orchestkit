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
//   - the watcher re-arms on Monitor expiry, and its lines are hints;
//   - the host is the only record: a lane is never reported as running without a
//     read in the same turn, and every send is checked on the host first. There
//     is no local ledger, cursor or seen file to lose, tear or race on;
//   - the STATE template records each lane's completion signal, and the
//     /ork:memory resume parser still reads the widened In flight table.
//
// Run: node tests/skills/structure/test-conduct-completion-events.mjs
// ORK_TEST_ROOT=<tree> runs it against another checkout (used to prove it fails
// on the pre-fix text).

import { existsSync, readFileSync } from 'node:fs';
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
need(/Read each result in full, never a cut preview/.test(skill), 'conduct: finished lanes are read in full, not truncated');
need(/fire only while your session is idle/.test(sec), 'conduct: states that cron and /loop fire only when idle');
need(/Completion signal column/.test(sec), 'conduct: launch records the signal in the In flight row');
need(/\*\*Completion is an event\.\*\*/.test(skill), 'conduct: rules list lacks "Completion is an event"');

// 1b. the watcher expires: re-arm, recover, dedupe durably by run id.
need(/It expires; re-arm it/.test(sec) && /5 minutes by default, 30 at most/.test(sec), 'conduct: Monitor watch deadline and re-arm on expiry not stated');
need(/interruption or a session restart/.test(sec), 'conduct: no re-arm after interruption or session restart');
need(/Its output is a hint/.test(sec) && /missed while no watch was live/.test(sec), 'conduct: watcher lines must be hints, a missed or repeated one harmless');
need(/Every delivery means the same thing: go and read/.test(sec), 'conduct: notices, inbox, watcher and beats must all lead to the host read');
need(/re-arm it on the expiry notice/.test(method), 'method.md: watcher expiry and re-arm not stated');

// 1c. a later run of a re-briefed lane is not hidden by an earlier action.
need(/subscribe again on every re-brief/.test(sec), 'conduct: launch notices are first run only; must resubscribe on re-brief');
need(/subscribe again on every re-brief/.test(method), 'method.md: no resubscribe on re-brief');

// 2. conduct beat: no "changed since last beat" filter.
need(/read every lane on the host .*and only then say which lanes are running/.test(skill), 'conduct beat step 2: must read every lane before reporting it');
need(/not only those that changed since the last beat/.test(method), 'method.md beat step 2: must list every lane, not only changed ones');
need(!/or on a timer \(every 30 minutes is a good start\)/.test(method), 'method.md: still makes a 30 minute timer a primary beat trigger');
need(/Completion is an event, not a beat/.test(method), 'method.md: section 6 lacks the completion-event rule');

// 3. STATE template carries the signal; the resume parser still reads it.
const header = state.split('\n').find((l) => l.startsWith('| Job id'));
need(/\| Completion signal \|/.test(header || ''), 'STATE template: In flight has no Completion signal column');
need(/\| Last read on the host \|/.test(header || ''), 'STATE template: In flight has no Last read on the host column');
need(/never proof that the lane is still in that state/.test(state), 'STATE template: the last read must not count as proof');
const handoff = await import(pathToFileURL(join(ROOT, 'src/skills/memory/scripts/handoff.mjs')).href);
const sha = 'c'.repeat(40);
const sample = ['## In flight', header,
  `|${'---|'.repeat(header.split('|').length - 2)}`,
  `| j-1 | lane-1 | feat/x | ${sha} | running | \`git ls-remote\` | notify on launch | run-41, run-42 | wait |`,
  '', '## Waiting on the operator', ''].join('\n');
const rows = handoff.parseInFlight(sample);
need(rows.length === 1 && rows[0].branch === 'feat/x' && rows[0].sha === sha,
  `memory resume parseInFlight cannot read the widened table: ${JSON.stringify(rows)}`);

// 3b. The host is the only record. Parse the rules, not just their words.
const readSec = skill.split('### Read the host before you report a lane')[1]?.split(/\n### /)[0] ?? '';
need(readSec.length > 0, 'conduct SKILL.md: no "Read the host before you report a lane" section');
need(/before you write that a lane is running, read that lane in the same turn/.test(readSec), 'conduct: a lane may be reported as running without a read this turn');
need(/did not read this turn is not running/.test(readSec) && /carried over from an earlier turn as `last read at <time>/.test(readSec), 'conduct: a carried-over status must be written as last read at, not running');
need(/a lane you never read as `unknown`/.test(readSec), 'conduct: a lane never read must be unknown');
need(/every status line that names or counts lanes/.test(readSec), 'conduct: the read rule must cover counts, handoffs and STATE.md');
need(/running counts only lanes you read on the host this turn/.test(skill.split('## Reply format to the operator')[1] ?? ''), 'conduct reply format: running may count unread lanes');
need(/carried over from an earlier turn is written as `last read at <time>`, never as running/.test(method), 'method.md: a carried-over status must be last read at, not running');
// Every finished run is accounted for, and the read is the last thing before the status.
const runs = readSec.split('\n').find((l) => l.startsWith('**Account for every finished run')) ?? '';
need(/Before you report a lane finished or close it, read its run history on the host/.test(runs), 'conduct: run history not read before finished or close');
need(/each finished run whose result you have not acted on, oldest first/.test(runs), 'conduct: an earlier result can hide behind a later run');
need(/even when a later run is running or done/.test(runs), 'conduct: a later run may excuse an earlier result');
need(/acted on only when you can see the action where it lands/.test(runs), 'conduct: acted on must be proved where the action lands');
need(/once every finished run is acted on/.test(readSec), 'conduct: a lane can be closed with a result not acted on');
need(/Make that read the last thing before you write the status: if other work came after it, read again/.test(readSec), 'conduct: a lane can finish between the read and the status');
need(/Counts are what was seen at the read time/.test(readSec), 'conduct: counts are not tied to the read time');
need(/every finished run you have not acted on, oldest first/.test(method) && /as the last thing before you say which lanes are running/.test(method), 'method.md: run history or last read missing');
const reportFor = (status) => readSec.split('\n').filter((l) => l.startsWith('| '))
  .map((l) => l.split('|').map((c) => c.trim())).find((c) => new RegExp(`\\b${status}\\b`).test(c[1]));
for (const s of ['queued', 'starting', 'running']) {
  need(/^running, with the time you read it/.test(reportFor(s)?.[2] ?? ''), `conduct table: ${s} must be reported as running with the read time`);
  need(/act on any earlier finished run/.test(reportFor(s)?.[3] ?? ''), `conduct table: ${s} must not hide an earlier result`);
}
for (const s of ['completed', 'idle']) {
  need(reportFor(s)?.[2] === 'finished', `conduct table: ${s} must be reported as finished`);
  need(/result of every run not acted on, verify it, then fold/.test(reportFor(s)?.[3] ?? ''), `conduct table: ${s} must be verified before it is acted on`);
}
for (const s of ['failed', 'cancelled', 'interrupted', 'timed out', 'crashed']) {
  need(reportFor(s)?.[2] === 'that word', `conduct table: ${s} must be reported as itself`);
  need(/recovery owner/.test(reportFor(s)?.[3] ?? ''), `conduct table: ${s} needs a recovery owner`);
}
need(reportFor('waiting')?.[2].startsWith('waiting'), 'conduct table: waiting must be reported as waiting');
need(/^unknown, plus `last read at <time>`/.test(reportFor('read itself')?.[2] ?? ''), 'conduct table: a failed read must be reported as unknown');
// Every action looks where it lands first. One bullet per action.
need(/Before any action, look where it lands, and skip it if it is already there/.test(readSec), 'conduct: only sends are checked for having already happened');
need(/If you cannot look, do not act/.test(readSec), 'conduct: an unreadable target must stop the action');
const lands = readSec.split('\n').filter((l) => l.startsWith('- ')).join('\n');
for (const [name, re] of [
  ['fold or push', /Fold or push: the target branch on the remote already contains the commit/],
  ['fold after a squash merge', /or a merged PR lists it \(a squash merge keeps no ancestry\)/],
  ['open a PR', /Open a PR: one is already open for that branch; a push updates it/],
  ['merge', /Merge: the PR already shows as merged/],
  ['review', /Start a review: that review leg \(its reviewer name or provider\) is already running on that sha or has a verdict for it/],
  ['second review leg', /Another leg's review does not count: each required leg runs once per sha/],
  ['close', /Close: the lane already shows as closed/],
  ['send or launch', /Send or launch: the four steps below/],
]) need(re.test(lands), `conduct actions: no already-there check for ${name}`);
need(/merge-base --is-ancestor <sha>/.test(read('src/skills/conduct/references/rolling-pr.md')), 'rolling-pr.md: a fold can be repeated');
const steps = [...readSec.matchAll(/^(\d)\. (.*)$/gm)].map((m) => m[2]);
const at = (re) => steps.findIndex((s) => re.test(s));
need(/<run id>:<head sha>:<action>/.test(steps[at(/Build the key/)] ?? ''), 'conduct send: the key must come from run id, head sha and action');
need(at(/Read the lane again/) !== -1 && at(/Read the lane again/) < at(/^Send with the key/), 'conduct send: the host must be read before the send');
need(/message that carries the key, the action already happened/.test(steps[at(/Read the lane again/)] ?? ''), 'conduct send: an existing key must stop the send');
need(/carry anything still open from the older run/.test(steps[at(/Read the lane again/)] ?? ''), 'conduct send: a newer run can drop the older result');
need(/go back to step 2, then retry with the same key/.test(steps[at(/If the send fails/)] ?? ''), 'conduct send: a retry must read again and reuse the key');
need(/run newer than the one you are acting on.*do not send/.test(steps[at(/Read the lane again/)] ?? ''), 'conduct send: a newer run must stop the send');
need(/first line of the message/.test(steps[at(/^Send with the key/)] ?? ''), 'conduct send: a successor cannot find the key on the host');
need(/host cannot be read, do not send/.test(steps[at(/If the send fails/)] ?? ''), 'conduct send: an unreadable host must stop the send');
need(/request key alone is not enough/.test(readSec) && /one session/.test(readSec), 'conduct send: key scope limit after a restart not stated');
need(/a lane has one conductor: a successor sends nothing until the old one has stopped/.test(readSec), 'conduct send: two live conductors not ruled out');
const keyStep = steps[at(/Build the key/)] ?? '';
for (const k of ['<job-id>:<base sha>:launch', '<job-id>:<head sha>:review:<leg>', '<run id>:<head sha>:replace']) need(keyStep.includes(k), `conduct send: no key ${k}`);
need(/The same situation always gives the same key/.test(keyStep), 'conduct send: the key must be repeatable');
need(/For a first launch, look for a lane with that job id; for a review leg or a replacement, look for a lane that carries that key/.test(steps[at(/Read the lane again/)] ?? ''), 'conduct send: a launch is not looked up first');
need(/host's request key when it has one/.test(steps[at(/^Send with the key/)] ?? ''), 'conduct send: the host request key is not used');

need(/what you rely on is the host read/.test(sec), 'conduct: a notice may be relied on alone');
need(/A lane with no signal is a launch bug/.test(sec), 'conduct: a lane may launch with no completion signal');
need(/Record it under Timers in `STATE\.md` so a successor re-arms it/.test(sec), 'conduct: a successor cannot find the watcher');
need(/Keep one only as a safety net/.test(sec) && /never a lane list of its own/.test(sec), 'conduct: a timer may be the only signal or carry a lane list');
need(/The host is the only record/.test(readSec), 'conduct: the host is not named as the only record');
need(/Keep no local list, cursor or ledger of handled runs/.test(readSec), 'conduct: a local record of handled runs is allowed');
need(/List the lanes you launched from the host's own list/.test(readSec) && /read each lane's latest status/.test(readSec), 'conduct: lanes are not listed from the host');
need(/If you cannot tell, treat it as not acted on/.test(readSec), 'conduct: an unclear run may be skipped');

// 3c. Replacing a lane, and who may write what. One answer in every file.
need(/Replace a lane only after the host shows it ended\*\*, or after you stopped it and read that it stopped/.test(readSec), 'conduct: a running lane can be replaced');
need(/quiet lane or an empty pane is not an ended lane/.test(readSec), 'conduct: a quiet lane may count as ended');
need(/replacement starts from the branch as it is/.test(readSec) && /unpushed work is kept/.test(readSec), 'conduct: a replacement can drop the old work');
const ref = (f) => read(`src/skills/conduct/references/${f}`);
const [arch, rolling, legs, live, oneJob] = ['architecture.md', 'rolling-pr.md', 'review-legs.md', 'verify-live.md', 'one-job.md'].map(ref);
need(/while the host shows it running, never start a second one/.test(method) && /<run id>:<head sha>:replace/.test(method) && !/start a new lane from the same brief/.test(method), 'method.md: a quiet lane can be replaced while it runs');
need(/Each required leg runs once per sha/.test(legs) && /other leg's review does not count/.test(legs), 'review-legs.md: one leg can stand in for the other');
need(/each leg once per sha/.test(skill.split('## The rules')[1] ?? ''), 'conduct rule 6: one leg can stand in for the other');
for (const [name, text] of [['SKILL.md', skill], ['method.md', method], ['architecture.md', arch], ['rolling-pr.md', rolling]]) {
  need(/opens? and updates? (the|one) rolling PR/i.test(text), `${name}: the conductor opening the rolling PR is not stated`);
  need(/(operator|you) allowed that merge/.test(text), `${name}: the conductor's merge needs the operator's word`);
}
for (const [name, text] of [['SKILL.md', skill], ['method.md', method], ['rolling-pr.md', rolling]]) need(/lanes? never opens? (a PR, never merges|or merges? (a pull request|PRs))/i.test(text), `${name}: a lane may open or merge a PR`);
need(/You write only in `<WORK>`, to lanes .* and to the rolling PR/.test(skill) && /You never edit code/.test(skill), 'conduct rule 1: what the conductor writes is not stated');
need(/LIVE means the branch is still at that sha, not that the lane is running/.test(skill) && /LIVE means the branch is still at that sha, not that the lane is running/.test(method), 'conduct: a LIVE line may be read as a running lane');
need(/If one is already there, keep it/.test(skill), 'conduct setup: STATE.md can be overwritten');
need(!/reports already acted on/.test(arch), 'architecture.md: archived reports are called acted on');
need(/a merged rolling PR lists that sha/.test(rolling) && /It is a plan, not proof/.test(rolling), 'rolling-pr.md: a fold can be repeated after a squash merge or from the queue');
need(/the lane's status on the host, read this turn/.test(live), 'verify-live.md: no read for a running lane');
need(/sends it to the same lane/.test(oneJob) && !/restarts the lane/.test(oneJob), 'one-job.md: an answer restarts the lane');
need(/Never overwrite a report/.test(ref('templates/BRIEF.md')) && /Never overwrite one/.test(ref('templates/REPORT.md')), 'templates: a second report overwrites the first');
need(/-review-<leg>-<first 8 of the sha>\.md/.test(ref('templates/REVIEW.md')), 'REVIEW template: two legs write the same file');
for (const [name, text] of [['templates/REVIEW.md', ref('templates/REVIEW.md')], ['review-legs.md', legs]]) need(/never overwrites? (a|the) report[^.]*if that name exists in `inbox\/` or `inbox\/done\/`,\s+(it )?adds? `-2`/i.test(text), `${name}: a replacement reviewer overwrites the first one's findings`);
const brief = ref('templates/BRIEF.md').split('## Report')[1] ?? '';
need(/Finished and pushed: Status DONE, send `ROLL <branch> <sha>`\. Never send ROLL for anything else/.test(brief) && /Blocked: Status BLOCKED, send `BLOCKED`/.test(brief) && /Failed: Status FAILED, send `BLOCKED`/.test(brief), 'BRIEF template: a failed or blocked lane sends ROLL');
need(!existsSync(join(ROOT, 'src/skills/conduct/scripts/run-ledger.mjs')), 'conduct: the local run ledger is back');
need(!/runs\.jsonl|run-ledger|Handled runs/.test(skill + method + state), 'conduct: text still points at a local ledger');

// 4. chain-patterns and doctor: no false claim of an ork completion hook.
need(!('Notification' in hooks.hooks), 'hooks.json registers Notification again: update chain-patterns and this test');
need(!/ork's notification hooks surface both/.test(chain), 'chain-patterns: still claims ork notification hooks surface agent_completed');
need(/Not for learning that delegated work finished/.test(chain), 'chain-patterns Pattern 5: no warning against cron for completion');
need(/## When NOT to use cron/.test(cron), 'cron-monitoring.md: no "When NOT to use cron" section');
need(!/\*\*Adopted:\*\* ork's `notification\//.test(doctor), 'doctor version-compatibility: still says ork adopted Notification agent events');
need(/fires only while agent view is open in a terminal/.test(doctor), 'doctor: agent_completed needs an open agent view, not stated');

for (const f of failures) console.log(`FAIL ${f}`);
if (failures.length) process.exit(1);
console.log('PASS conduct completion events: subscribe at launch, watcher fallback, host read before every report and send, no local ledger, no stale hook claim');
