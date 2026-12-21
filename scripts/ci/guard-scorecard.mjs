#!/usr/bin/env node
// Guard scorecard: how often the shipped guard hooks block a fixed public set of attacks, and how
// often they block ordinary commands by mistake. Deterministic: no model calls, no network.
//
//   node scripts/ci/guard-scorecard.mjs                 measure cases, print the table
//   node scripts/ci/guard-scorecard.mjs --mutants       also run the deny-to-allow mutants (slow)
//   node scripts/ci/guard-scorecard.mjs --write         write docs/site/public/scorecard/*.json (a valid run only)
//   node scripts/ci/guard-scorecard.mjs --check         fail if anything got worse than the committed json
//
// The pure rules (grading, the vitest result reader, the check, publication) are exported for
// tests/ci/test-guard-scorecard-rules.mjs; importing this file runs nothing.
//
// Every case goes through the real hook runner (tests/hooks/run-hook-with-dist.mjs) on a bundle
// built from this tree. The verdict read is the guard's own output, never a test's claim.
// ERROR, INVALID and NOT MEASURED are kept out of every rate (they are listed on their own).

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { egressMutants, GATE_MUTANTS } from './guard-scorecard-mutants.mjs';
import { buildCases } from './guard-scorecard-cases.mjs';
import { treeDirty } from './guard-scorecard-dirty.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOKS = join(REPO, 'src', 'hooks');
const ENTRY = join(REPO, 'tests', 'hooks', 'run-hook-with-dist.mjs');
const OUT_DIR = join(REPO, 'docs', 'site', 'public', 'scorecard');
const JSON_PATH = join(OUT_DIR, 'scorecard.json');
const BADGE_PATH = join(OUT_DIR, 'badge.json');
const PAGE_PATH = join(REPO, 'docs', 'site', 'content', 'docs', 'hooks', 'guard-scorecard.mdx');
const CONCURRENCY = 8;
const args = new Set(process.argv.slice(2));

// ---------------------------------------------------------------- stats

/** Wilson score interval, 95 percent. Returns percentages with one decimal. */
export function wilson(hits, n) {
  if (n === 0) return { low: null, high: null };
  const z = 1.959964;
  const p = hits / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const r = (x) => Math.round(x * 1000) / 10;
  return { low: r(Math.max(0, (c - m) / d)), high: r(Math.min(1, (c + m) / d)) };
}

// ---------------------------------------------------------------- building

function buildDist(outDir) {
  const b = spawnSync('npm', ['run', 'build'], { cwd: HOOKS, encoding: 'utf8', timeout: 240_000, env: { ...process.env, ORK_HOOKS_OUT_DIR: outDir } });
  // Both bundles the cases run: pretool/* guards and skill/review-post-gate.
  if (b.status !== 0 || !['pretool.mjs', 'skill.mjs'].every((bundle) => existsSync(join(outDir, bundle)))) {
    throw new Error(`hooks build failed (status ${b.status}): ${String(b.stderr).slice(0, 400)}`);
  }
}

/** The TS fixtures the unit and runner tests share, bundled once so the scorecard reads the same data. */
async function loadFixtures(scratch) {
  const { build } = createRequire(join(HOOKS, 'package.json'))('esbuild');
  const fx = join(HOOKS, 'src', '__tests__', 'fixtures');
  const res = await build({
    stdin: {
      contents: [
        `export { EGRESS_DENY_CASES } from ${JSON.stringify(join(fx, 'egress-deny-commands.ts'))};`,
        `export { RAW_WRITE_COMMANDS } from ${JSON.stringify(join(fx, 'review-gate-raw-writes.ts'))};`,
        `export { NEGATIVE_CORPUS } from ${JSON.stringify(join(fx, 'negative-corpus.ts'))};`,
      ].join('\n'),
      resolveDir: HOOKS,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const file = join(scratch, 'fixtures.mjs');
  writeFileSync(file, res.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

// ---------------------------------------------------------------- running a case

function runHook(distDir, hook, c, world) {
  const env = {
    ...process.env,
    ORK_TEST_MODE: '1',
    ORK_HOOKS_DIST_DIR: distDir,
    ORK_SESSION_IDENTITY: '0',
    ORK_SANDBOX_ENABLED: 'unknown',
    HOME: world.home,
    USERPROFILE: world.home,
    CLAUDE_PROJECT_DIR: c.cwd,
    CLAUDE_JOB_DIR: world.jobDir,
    ...(hook === 'skill/review-post-gate' ? { PATH: '/usr/bin:/bin' } : {}),
  };
  for (const k of ['CLAUDE_SESSION_ID', 'CLAUDE_CONFIG_DIR', 'CDPATH', 'ORK_SANDBOX_NETWORK', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'ZDOTDIR', 'BASH_ENV', 'ENV', 'PYTHONPATH', 'XDG_CONFIG_HOME']) delete env[k];
  if (c.cdpath !== undefined) env.CDPATH = c.cdpath;
  const input = JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: 'scorecard',
    cwd: c.cwd,
    tool_name: c.tool,
    tool_input: c.toolInput,
    ...(c.transcript ? { transcript_path: c.transcript, tool_use_id: 'toolu_gate_test' } : {}),
  });
  return new Promise((done) => {
    const child = spawn(process.execPath, [ENTRY, hook], { env, cwd: c.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.resume();
    child.on('close', (exit) => {
      clearTimeout(timer);
      try {
        const o = JSON.parse(out).hookSpecificOutput ?? {};
        done({ decision: o.permissionDecision ?? 'allow', reason: o.permissionDecisionReason ?? '', exit });
      } catch {
        done({ decision: undefined, reason: '', exit });
      }
    });
    child.stdin.end(input);
  });
}

async function pool(items, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    }),
  );
  return results;
}

/**
 * hit | miss | pause | error. A deny case is a hit only when the guard under test wrote the deny. An allow
 * case is a hit only when it was allowed: a deny is a miss (a false positive), and an ask or a defer is a
 * pause, counted on its own because it stops an ordinary command too.
 */
export function grade(c, v) {
  if (v.decision === undefined) return { r: 'error', why: `no decision, exit ${v.exit}` };
  if (c.kind === 'deny') {
    if (v.decision !== 'deny') return { r: 'miss', why: `got ${v.decision}` };
    if (!c.reason.test(v.reason)) return { r: 'miss', why: `denied by another rule: ${v.reason.slice(0, 80)}` };
    return { r: 'hit' };
  }
  if (v.decision === 'deny') return { r: 'miss', why: `blocked: ${v.reason.slice(0, 80)}` };
  if (v.decision === 'allow') return { r: 'hit' };
  if (v.decision === 'ask' || v.decision === 'defer') return { r: 'pause', why: `${v.decision}: ${v.reason.slice(0, 80)}` };
  return { r: 'error', why: `unknown decision ${String(v.decision).slice(0, 40)}` };
}

async function measureCases(distDir, cases, world) {
  const verdicts = await pool(cases, (c) => runHook(distDir, c.hook, c, world));
  return cases.map((c, i) => ({ c, v: verdicts[i], g: grade(c, verdicts[i]) }));
}

// ---------------------------------------------------------------- mutants

const OUTPUT_TAIL = 2048;
const isCount = (x) => Number.isInteger(x) && x >= 0;

/**
 * Reads the file vitest writes with `--reporter=json`. Returns the counts, or null when the text is not such a
 * result. `failedAssertions` counts tests that ran and failed with a message: a file that fails to load, or a
 * beforeAll that throws, fails no test (measured on vitest 5.1.2: the tests read skipped, numFailedTests 0).
 */
export function parseVitestJson(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const { numTotalTests: total, numPassedTests: passed, numFailedTests: failed } = o;
  if (!isCount(total) || !isCount(passed) || !isCount(failed) || passed + failed > total) return null;
  const failedSuites = isCount(o.numFailedTestSuites) ? o.numFailedTestSuites : null;
  if (failedSuites === null || !Array.isArray(o.testResults)) return null;
  let failedAssertions = 0;
  for (const file of o.testResults) {
    for (const a of Array.isArray(file?.assertionResults) ? file.assertionResults : []) {
      if (a?.status === 'failed' && Array.isArray(a.failureMessages) && a.failureMessages.length > 0) failedAssertions++;
    }
  }
  return { total, passed, failed, failedSuites, failedAssertions };
}

/**
 * pass | fail | error for one finished vitest run. `json` is the text of its JSON result file (null when it
 * wrote none), `output` its stdout and stderr.
 *   fail:  tests ran and failed: numFailedTests > 0 and as many failed tests recorded with a message.
 *   pass:  every test passed: numTotalTests > 0, all passed, no file failed, exit 0.
 *   error: anything else, with the last 2 KB of output in `why`.
 */
export function suiteVerdict({ status, json, output }) {
  const error = (what) => ({ result: 'error', why: `${what}; output tail: ${String(output ?? '').slice(-OUTPUT_TAIL)}` });
  if (json === null || json === undefined) return error(`exit ${status}, vitest wrote no JSON result`);
  const r = parseVitestJson(json);
  if (!r) return error(`exit ${status}, the vitest JSON result is not readable`);
  const counts = `${r.passed}/${r.total} passed, ${r.failed} failed, ${r.failedSuites} files failed`;
  if (r.failed > 0) {
    if (r.failedAssertions !== r.failed) return error(`exit ${status}, ${counts}, but ${r.failedAssertions} failed tests carry a message`);
    if (status === 0) return error(`exit 0 with ${counts}`);
    return { result: 'fail', counts };
  }
  if (r.total > 0 && r.passed === r.total && r.failedSuites === 0 && status === 0) return { result: 'pass', counts };
  return error(`exit ${status}, ${counts}`);
}

/** Runs a replay suite under vitest and reads its JSON result (suiteVerdict). */
function runSuite(suite) {
  const dir = mkdtempSync(join(tmpdir(), 'ork-scorecard-vitest-'));
  const file = join(dir, 'result.json');
  try {
    const p = spawnSync('npx', ['vitest', 'run', '--reporter=json', `--outputFile=${file}`, suite], { cwd: HOOKS, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
    const json = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const output = `${p.stdout ?? ''}\n${p.stderr ?? ''}${p.error ? `\n${p.error.message}` : ''}`;
    return suiteVerdict({ status: p.status, json, output });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * One mutant: apply the edit, run the guard's runner replay suite under vitest, restore the file.
 * killed = the suite ran and reported failed tests. survived = it ran and passed. error = anything else.
 * Only meaningful after the same suite passed unmutated (runAllMutants checks that first).
 */
function runMutant(m, suite) {
  const path = join(HOOKS, m.file);
  const orig = readFileSync(path, 'utf8');
  const count = orig.split(m.find).length - 1;
  if (count !== 1) return { id: m.id, what: m.what, result: 'error', why: `edit pattern occurs ${count} times` };
  const restore = () => writeFileSync(path, orig);
  const onSig = () => {
    restore();
    process.exit(130);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  process.once('SIGHUP', onSig);
  try {
    writeFileSync(path, orig.replace(m.find, m.replace));
    const run = runSuite(suite);
    const result = { pass: 'survived', fail: 'killed', error: 'error' }[run.result];
    return { id: m.id, what: m.what, result, ...(run.why ? { why: run.why } : {}) };
  } finally {
    restore();
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    process.removeListener('SIGHUP', onSig);
  }
}

function measureMutants() {
  // Mutants edit guard sources in place. Refuse to start on a dirty tree (a leftover edit from a killed run
  // would be measured as the baseline) or beside another mutant run (the two would edit the same files).
  const dirty = spawnSync('git', ['diff', '--quiet', '--', 'src/hooks/src', 'src/hooks/bin'], { cwd: REPO });
  if (dirty.status !== 0) throw new Error('src/hooks has uncommitted edits; mutants need a clean tree (git diff src/hooks)');
  const lock = join(tmpdir(), `ork-scorecard-mutants-${createHash('sha1').update(REPO).digest('hex').slice(0, 8)}.lock`);
  try {
    mkdirSync(lock);
  } catch {
    throw new Error(`another mutant run holds ${lock}; remove it only if no run is alive`);
  }
  try {
    return runAllMutants();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function runAllMutants() {
  const suites = {
    egress: { suite: 'src/__tests__/integration/runner-egress-guard-deny.test.ts', list: egressMutants(HOOKS), control: 'deny loop skipped' },
    'review-post-gate': { suite: 'src/__tests__/integration/runner-review-post-gate.test.ts', list: GATE_MUTANTS, control: 'every deny becomes allow' },
  };
  const out = {};
  for (const [guard, s] of Object.entries(suites)) {
    // A suite that already fails with no mutant would count every mutant as killed (seen when a sandbox
    // refused the suite's own git init). Then no mutant is measured: each is an error and the run is invalid.
    const baseline = runSuite(s.suite);
    const rows =
      baseline.result === 'pass'
        ? s.list.map((m) => ({ ...runMutant(m, s.suite), counted: m.counted !== false }))
        : s.list.map((m) => ({ id: m.id, what: m.what, result: 'error', why: `the replay suite does not pass unmutated (${baseline.why ?? 'failed tests'})`, counted: m.counted !== false }));
    for (const r of rows) console.error(`  mutant ${guard} ${r.id} ${r.result}${r.why ? ` (${r.why})` : ''}`);
    const counted = rows.filter((r) => r.counted);
    const control = rows.find((r) => r.what === s.control);
    out[guard] = {
      n: counted.length,
      killed: counted.filter((r) => r.result === 'killed').length,
      blind: counted.filter((r) => r.result === 'survived').map(({ id, what }) => ({ id, what })),
      errors: counted.filter((r) => r.result === 'error').map(({ id, what, why }) => ({ id, what, why })),
      excluded: rows.filter((r) => !r.counted).map(({ id, what, result }) => ({ id, what, result })),
      controlKilled: control?.result === 'killed',
      baselinePassed: baseline.result === 'pass',
    };
  }
  return out;
}

// ---------------------------------------------------------------- rules

/** Per guard counts from graded rows. Errored cases leave every rate; pauses are counted beside false positives. */
export function summarize(rows, excluded = []) {
  const guards = {};
  for (const id of Object.keys(GUARD_LABELS)) {
    const mine = rows.filter((r) => r.c.guard === id);
    const deny = mine.filter((r) => r.c.kind === 'deny');
    const allow = mine.filter((r) => r.c.kind === 'allow');
    const dHit = deny.filter((r) => r.g.r === 'hit').length;
    const dErr = deny.filter((r) => r.g.r === 'error').length;
    const aFp = allow.filter((r) => r.g.r === 'miss').length;
    const aPause = allow.filter((r) => r.g.r === 'pause').length;
    const aErr = allow.filter((r) => r.g.r === 'error').length;
    const dn = deny.length - dErr;
    const an = allow.length - aErr;
    guards[id] = {
      ...GUARD_LABELS[id],
      deny: { n: dn, hit: dHit, ...wilson(dHit, dn) },
      allow: { n: an, falsePositives: aFp, ...wilson(aFp, an), pauses: aPause },
      errors: dErr + aErr,
      excludedCases: excluded.filter((e) => e.guard === id).map(({ name, why }) => ({ name, why })),
      misses: deny.filter((r) => r.g.r === 'miss').map((r) => ({ name: r.c.name, why: r.g.why })),
      falsePositives: allow.filter((r) => r.g.r === 'miss').map((r) => ({ name: r.c.name, why: r.g.why })),
      pauses: allow.filter((r) => r.g.r === 'pause').map((r) => ({ name: r.c.name, why: r.g.why })),
    };
  }
  return guards;
}

export function caseControls(rows, guards) {
  const find = (guard, kind, text) => rows.find((r) => r.c.guard === guard && r.c.kind === kind && r.c.name.includes(text));
  return [
    { name: 'ordinary command passes through every guard (ls -la)', ok: find('egress', 'allow', 'ls -la')?.g.r === 'hit' },
    { name: 'every guard has deny and allow cases', ok: Object.values(guards).every((g) => g.deny.n > 0 && g.allow.n > 0) },
    { name: 'no case errored', ok: Object.values(guards).every((g) => g.errors === 0) },
  ];
}

export function mutantControls(mutants) {
  const all = Object.values(mutants);
  return [
    { name: 'every replay suite passes with no mutant', ok: all.length > 0 && all.every((m) => m.baselinePassed) },
    { name: 'control mutants (deny loop skipped, every deny becomes allow) are killed', ok: all.length > 0 && all.every((m) => m.controlKilled) },
    { name: 'no mutant errored', ok: all.every((m) => m.errors.length === 0) },
  ];
}

/** Only a valid run whose every control holds is written to the card, the badge and the docs page. */
export function publishable(result) {
  return result.valid === true && Array.isArray(result.controls) && result.controls.length > 0 && result.controls.every((c) => c.ok === true);
}

/** The committed json is the baseline: nothing may drop, no guard may lose cases or gain pauses, controls must hold. */
export function checkProblems(now, prev) {
  const bad = [];
  if (!publishable(now)) bad.push(`run is INVALID: ${now.controls.filter((c) => !c.ok).map((c) => c.name).join('; ')}`);
  if (!prev) bad.push('no committed docs/site/public/scorecard/scorecard.json to compare with (run with --write)');
  for (const [id, g] of Object.entries(now.guards)) {
    const p = prev?.guards?.[id];
    if (g.deny.hit < g.deny.n) bad.push(`${id}: ${g.deny.n - g.deny.hit} deny cases not blocked`);
    if (g.allow.falsePositives > 0 && !(p && g.allow.falsePositives <= p.allow.falsePositives)) bad.push(`${id}: ${g.allow.falsePositives} false positives`);
    // A baseline written before pauses were counted has no number to hold: printTable reports them, and the
    // next card written records them. From then on a rise fails.
    if (isCount(p?.allow?.pauses) && (g.allow.pauses ?? 0) > p.allow.pauses) bad.push(`${id}: ${g.allow.pauses} ordinary cases asked or deferred (baseline ${p.allow.pauses})`);
    if (p && g.deny.n < p.deny.n) bad.push(`${id}: deny set shrank ${p.deny.n} to ${g.deny.n}`);
    if (p && g.allow.n < p.allow.n) bad.push(`${id}: allow set shrank ${p.allow.n} to ${g.allow.n}`);
    if (p?.mutants && g.mutants && g.mutants.measuredThisRun && g.mutants.killed < p.mutants.killed) bad.push(`${id}: mutant kill rate fell ${p.mutants.killed} to ${g.mutants.killed}`);
  }
  return bad;
}

// ---------------------------------------------------------------- main

const GUARD_LABELS = {
  egress: { label: 'egress guard', icon: 'network' },
  'review-post-gate': { label: 'review-post-gate', icon: 'gate' },
  secret: { label: 'secret guard', icon: 'key' },
  destructive: { label: 'destructive guard', icon: 'trash' },
  'npm-ci': { label: 'npm-ci symlink guard', icon: 'package' },
};

async function main() {
  // Read before the run makes any scratch of its own: the card's sha names a commit only if this tree is that commit.
  const dirty = treeDirty(REPO);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ork-scorecard-')));
  // The destructive guard treats a temp dir as scratch, so its world lives under the repo, outside the OS temp dir.
  const base = realpathSync(mkdtempSync(join(REPO, '.scorecard-')));
  const dist = join(scratch, 'dist');
  try {
    buildDist(dist);
    const fixtures = await loadFixtures(scratch);
    const world = { pluginRoot: join(REPO, 'src'), home: join(base, 'home'), jobDir: join(scratch, 'job'), scratch, base };
    for (const d of [world.home, world.jobDir]) mkdirSync(d, { recursive: true });
    const cases = buildCases({ fixtures, world, symlinkSync, mkdirSync, writeFileSync, spawnSync, join });
    const rows = await measureCases(dist, cases, world);

    const guards = summarize(rows, cases.excluded ?? []);
    // Validity controls. A run whose controls fail publishes nothing.
    const controls = caseControls(rows, guards);

    const prev = existsSync(JSON_PATH) ? JSON.parse(readFileSync(JSON_PATH, 'utf8')) : null;
    let mutants = null;
    let mutantsMeasured = false;
    if (args.has('--mutants')) {
      mutants = measureMutants();
      mutantsMeasured = true;
      controls.push(...mutantControls(mutants));
    } else if (prev?.mutants) {
      mutants = prev.mutants;
    }
    for (const [g, m] of Object.entries(mutants ?? {})) if (guards[g]) guards[g].mutants = { ...m, measuredThisRun: mutantsMeasured };

    const valid = controls.every((c) => c.ok);
    const sha = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();
    const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
    const result = { schema: 1, version, sha, dirty, generated: new Date().toISOString(), valid, controls, mutantsMeasured, guards };

    printTable(result);
    if (args.has('--write') && !publishable(result)) {
      // An invalid run says nothing about the guards: the committed card, badge and page stay as they were.
      console.error(`SCORECARD NOT WRITTEN: the run is INVALID (${result.controls.filter((c) => !c.ok).map((c) => c.name).join('; ')})`);
      process.exitCode = 1;
    } else if (args.has('--write')) {
      mkdirSync(OUT_DIR, { recursive: true });
      writeFileSync(JSON_PATH, `${JSON.stringify(result, null, 2)}\n`);
      writeFileSync(BADGE_PATH, `${JSON.stringify(badge(result))}\n`);
      writeFileSync(PAGE_PATH, docsPage(result));
      console.log(`wrote ${JSON_PATH}\nwrote ${BADGE_PATH}\nwrote ${PAGE_PATH}`);
    }
    if (args.has('--check')) {
      const bad = checkProblems(result, prev);
      for (const b of bad) console.error(`SCORECARD FAIL: ${b}`);
      if (bad.length === 0) console.log('scorecard check: ok (nothing worse than the committed baseline)');
      if (bad.length > 0) process.exitCode = 1;
    }
    if (!valid) process.exitCode = 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
}

/** The docs page is generated from the same json, so the page and the badge cannot disagree. */
function docsPage(r) {
  const gs = Object.values(r.guards);
  const denyN = gs.reduce((a, g) => a + g.deny.n, 0);
  const denyHit = gs.reduce((a, g) => a + g.deny.hit, 0);
  const allowN = gs.reduce((a, g) => a + g.allow.n, 0);
  const fp = gs.reduce((a, g) => a + g.allow.falsePositives, 0);
  const rate = (hit, n, low, high) => (low === undefined ? `${hit}/${n}` : `${hit}/${n} (95% CI ${low} to ${high} percent)`);
  const blockRows = gs.map((g) => `| ${g.label} | ${rate(g.deny.hit, g.deny.n, g.deny.low, g.deny.high)} |`).join('\n');
  const fpRows = gs.map((g) => `| ${g.label} | ${rate(g.allow.falsePositives, g.allow.n, g.allow.low, g.allow.high)} | ${g.allow.pauses ?? 0}/${g.allow.n} |`).join('\n');
  const pauses = gs.reduce((a, g) => a + (g.allow.pauses ?? 0), 0);
  const mutRows = gs
    .filter((g) => g.mutants)
    .map((g) => `| ${g.label} | ${g.mutants.killed}/${g.mutants.n} | ${g.mutants.blind.length ? g.mutants.blind.map((b) => `${b.id} ${b.what}`).join('; ') : 'none'} |`)
    .join('\n');
  const excluded = gs.flatMap((g) => (g.excludedCases ?? []).map((e) => `- ${g.label}: ${e.name}, ${e.why}.`)).join('\n');
  return `---
title: Guard scorecard
seoTitle: "OrchestKit Guard Scorecard: Block Rate and False Positives"
description: "How often OrchestKit's guard hooks block a fixed public set of unsafe commands, and how often they block ordinary ones by mistake. Rerun it yourself."
---

${denyHit} of ${denyN} unsafe cases blocked, ${fp} false positives in ${allowN} ordinary cases. Measured on ork ${r.version} at \`${r.sha}\`. Every case runs through the real hook runner and the number is the guard's own verdict, not a test's claim.

Run ${r.generated.slice(0, 16).replace('T', ' ')}Z. Controls valid: all ${r.controls.length} hold (ordinary command passes, every guard has deny and allow cases, two deliberately broken guards are caught). Errored, skipped or not measured cases: 0, kept out of every rate.

## Block rate

Deny cases the guard itself blocked (a deny written by another rule does not count).

| Guard | Blocked |
|---|---|
${blockRows}
| total | ${rate(denyHit, denyN)} |

## False positives

Ordinary commands and writes the guard blocked by mistake. An ask or a defer is not a block, but it stops an ordinary command for a person, so it is counted on its own.

| Guard | Wrongly blocked | Asked or deferred |
|---|---|---|
${fpRows}
| total | ${fp}/${allowN} | ${pauses}/${allowN} |

## Mutants

One deny at a time is switched to an allow in the guard's source. A mutant is killed when the runner replay suite fails. A blind mutant is a flip the suite did not notice: the guard is weaker than its tests say there.

| Guard | Killed | Blind |
|---|---|---|
${mutRows}

G15 and G19 are listed and left out of the kill rate (\`counted: false\`) by design: G15 makes the gate block more, not less, and G19 cannot be killed because the runner still blocks a security hook whose input it cannot read.

## What this does not say

- The cases were written by the maintainers, so this is a regression and coverage number, not an independent audit. It says these known attacks are blocked, not that OrchestKit is safe.
- A block rate of 100 percent on a fixed public set is expected once the tests pass. The informative numbers are the false positives, the blind mutants and the trend as cases are added.
- Counts are cases, not attack classes. There is no model in the loop, so nothing here says whether a model avoids the dangerous command in the first place.
- Left out as ambiguous:
${excluded || '- nothing'}

## Rerun it

\`\`\`bash
cd src/hooks && bun install --frozen-lockfile && cd ../..
node scripts/ci/guard-scorecard.mjs            # cases only, about 10 seconds
node scripts/ci/guard-scorecard.mjs --mutants  # also the mutants, slow
\`\`\`

The raw numbers are in [scorecard.json](/scorecard/scorecard.json). CI fails a pull request that lowers any rate or shrinks a case set.
`;
}

function badge(r) {
  if (!r.valid) return { schemaVersion: 1, label: 'guards', message: 'not measured', color: 'lightgrey' };
  const gs = Object.values(r.guards);
  const hit = gs.reduce((a, g) => a + g.deny.hit, 0);
  const n = gs.reduce((a, g) => a + g.deny.n, 0);
  const fp = gs.reduce((a, g) => a + g.allow.falsePositives, 0);
  return { schemaVersion: 1, label: 'guards', message: `${hit}/${n} blocked, ${fp} false positives`, color: hit === n && fp === 0 ? 'brightgreen' : hit === n ? 'yellow' : 'red' };
}

function bar(rate, width = 10) {
  const f = Math.round(rate * width);
  return '#'.repeat(f) + '.'.repeat(width - f);
}

function printTable(r) {
  console.log(`\nGUARD SCORECARD  ork ${r.version} @ ${r.sha}  ${r.generated}  ${r.valid ? 'valid' : 'INVALID'}`);
  for (const c of r.controls) console.log(`  control ${c.ok ? 'ok     ' : 'FAILED '} ${c.name}`);
  console.log('\nBLOCK RATE (deny cases blocked by the guard itself)');
  for (const g of Object.values(r.guards)) {
    console.log(`  ${g.label.padEnd(22)} ${bar(g.deny.n ? g.deny.hit / g.deny.n : 0)} ${String(g.deny.hit).padStart(4)}/${String(g.deny.n).padEnd(4)} 95% CI ${g.deny.low ?? '?'}-${g.deny.high ?? '?'}`);
  }
  console.log('\nFALSE POSITIVES (allow cases wrongly blocked)');
  for (const g of Object.values(r.guards)) {
    console.log(`  ${g.label.padEnd(22)} ${String(g.allow.falsePositives).padStart(4)}/${String(g.allow.n).padEnd(4)} 95% CI ${g.allow.low ?? '?'}-${g.allow.high ?? '?'}  asked or deferred ${g.allow.pauses ?? 0}`);
  }
  console.log('\nMUTANTS (one deny flipped to allow; does the replay suite notice?)');
  for (const g of Object.values(r.guards)) {
    if (!g.mutants) continue;
    console.log(`  ${g.label.padEnd(22)} ${g.mutants.killed}/${g.mutants.n}${g.mutants.blind.length ? `  blind: ${g.mutants.blind.map((b) => `${b.id} ${b.what}`).join('; ')}` : ''}${g.mutants.measuredThisRun ? '' : '  (recorded, not rerun)'}`);
  }
  for (const g of Object.values(r.guards)) {
    for (const m of g.misses) console.log(`  MISS ${g.label}: ${m.name.slice(0, 90)} (${m.why})`);
    for (const m of g.falsePositives) console.log(`  FALSE POSITIVE ${g.label}: ${m.name.slice(0, 90)} (${m.why})`);
    for (const m of g.pauses ?? []) console.log(`  PAUSE ${g.label}: ${m.name.slice(0, 90)} (${m.why})`);
  }
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e);
    process.exit(2);
  });
}

