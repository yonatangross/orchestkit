#!/usr/bin/env node
// ============================================================================
// staleness-clock-bomb lab page: the date simulator must not contradict Python (#5477)
// ============================================================================
// WHAT THIS GUARDS
//
//   The page simulates what staleness_cron.py does with ORK_MEMORY_NOW_OVERRIDE.
//   It rounded fractional seconds to milliseconds before choosing a day, so
//   23:59:59.999999Z was reported under tomorrow's filename, and it rejected the
//   basic date 20260520 that the script accepts.
//
//   The page script runs here in a vm against a stub of the DOM it touches. Its
//   answers are compared with the real _now_from_env() from src/, so the oracle
//   is Python itself, not a second copy of the grammar. For any input the page
//   may either agree with Python or say it does not simulate that form. It may
//   never claim a different result.
//
//   docs/site/public/lab/staleness-clock-bomb.html is the served copy, rebuilt
//   from the source page, so both files are checked.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PAGES = [
  ['source', 'docs/fix--staleness-clock-bomb/index.html'],
  ['lab copy', 'docs/site/public/lab/staleness-clock-bomb.html'],
];
const ISSUE_INPUTS = ['2026-05-20T23:59:59.999999Z', '20260520'];

// Forms the page must simulate. Without this list, answering "not simulated" to
// everything would pass the no-contradiction check.
const MUST_SIMULATE = [
  ...ISSUE_INPUTS,
  '',
  ' ',
  'garbage',
  '2026-05-20',
  '2026-05-20T00:00:00Z',
  '2026-05-20T00:00:00z',
  '2026-05-20 12:00:00',
  '2026-05-20T00:00:00.123456Z',
  '2026-05-20T23:59:59,999999Z',
  '2026-05-20T23:59:59.9999999999Z',
  '2026-05-21T02:30:00+03:00',
  '2026-05-21T02:30:00+0300',
  '2026-05-21T02:30:00+03',
  '2026-05-21T02:30+03:00',
  '2026-05-21T02:30:00+03:00:15',
  '2026-05-21T02:30:00+033015',
  '2026-05-21T02:30:00-05:30',
  '2026-02-30T00:00:00Z',
  '20260230',
  '20260520T235959.999999Z',
  '20260520T23:59:59Z',
  '2026-05-20T235959',
];

// Forms whose result depends on the Python version, or that the page leaves out
// on purpose. It must say so instead of guessing.
const MUST_DECLARE_UNSUPPORTED = [
  '2026-W21',
  '2026W213',
  '2026-05-20T24:00:00Z',
  '2026-05-20T00:00:00+00:90',
  '2026-05-20T00:00:00+00:00:90',
  '2026-05-20T00:00:00+03:00:00.5',
  '0999-05-20',
  '9999-12-31T23:00:00-05:00',
];

function pageScript(file) {
  const page = readFileSync(join(root, file), 'utf8');
  const afterMain = page.slice(page.indexOf('</main>'));
  const openTag = '<script>';
  const start = afterMain.indexOf(openTag);
  const end = start === -1 ? -1 : afterMain.indexOf('</script>', start);
  assert.ok(end !== -1, `${file} must keep its inline script after </main>`);
  return afterMain.slice(start + openTag.length, end);
}

function loadPage(file) {
  const element = () => ({
    value: '',
    innerHTML: '',
    textContent: '',
    dataset: {},
    rows: [],
    addEventListener() {},
    appendChild(child) {
      this.rows.push(child);
    },
  });
  const elements = new Map();
  const byKey = (key) => {
    if (!elements.has(key)) elements.set(key, element());
    return elements.get(key);
  };
  const document = {
    getElementById: byKey,
    querySelector: byKey,
    querySelectorAll: () => [],
    createElement: element,
  };
  const context = vm.createContext({ document });
  vm.runInContext(pageScript(file), context);
  return {
    answer: (raw) => context.sim(context.parse(raw), true),
    shown(raw) {
      byKey('val').value = raw;
      context.compare();
      return byKey('new').innerHTML;
    },
    table: byKey('#truth tbody').rows.map((row) => row.innerHTML),
    summary: byKey('truth-summary').textContent,
  };
}

// Deterministic corpus: every combination of the parts below, then seeded
// single-character mutations of those strings.
function corpus() {
  const dates = ['2026-05-20', '20260520', '2026-12-31', '20261231', '0000-05-20', '0999-05-20', '1000-01-01',
    '9999-12-31', '2026-02-30', '20260230', '2026-13-01', '2026-0520', '202605-20', '2026-W21', '2026W213', '2026-5-20'];
  const separators = ['T', ' ', 'x', '1'];
  const times = ['', '00', '23', '24', '23:59', '2359', '23:59:59', '235959', '23:59:60', '24:00:00', '23:5959', '2359:59', '12:', '1'];
  const fractions = ['', '.9', '.999999', ',999999', '.9999999999', '.'];
  const offsets = ['', 'Z', 'z', '+00:00', '+03:00', '+0300', '+03', '-05:30', '+033015', '+03:00:15', '+23:59',
    '-23:59', '+24:00', '+00:90', '+00:00:90', '+03:00:00.5', '+3', 'ZZ'];
  const out = new Set(['', ' ', 'garbage', ...MUST_SIMULATE, ...MUST_DECLARE_UNSUPPORTED]);
  for (const d of dates) {
    out.add(d);
    for (const s of separators) {
      for (const t of times) {
        for (const f of fractions) {
          for (const o of offsets) out.add(`${d}${s}${t}${f}${o}`);
        }
      }
    }
  }
  let seed = 5477;
  const next = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const base = [...out];
  const alphabet = '0123456789-:+.,TZWz \n١';
  for (let i = 0; i < 40000; i++) {
    const text = base[next(base.length)];
    const at = next(text.length + 1);
    const cut = next(3) === 0 ? 0 : 1;
    const add = next(3) === 0 ? '' : alphabet[next(alphabet.length)];
    out.add(text.slice(0, at) + add + text.slice(at + cut));
  }
  return [...out];
}

// The real override parser from src/, run once over the whole corpus.
function pythonAnswers(inputs) {
  const program = `
import json, os, sys
sys.path.insert(0, sys.argv[1])
import staleness_cron as cron
out = []
for raw in json.load(sys.stdin):
    if raw == "":
        out.append("unset")
        continue
    os.environ[cron.NOW_OVERRIDE_ENV] = raw
    try:
        now = cron._now_from_env()
    except OverflowError:
        out.append("crash")
        continue
    out.append(None if now is None else now.strftime("%Y-%m-%dT%H:%M:%S"))
json.dump(out, sys.stdout)
`;
  const run = spawnSync('python3', ['-c', program, join(root, 'src/skills/memory/scripts')], {
    input: JSON.stringify(inputs),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(run.status, 0, `python3 oracle failed: ${run.error ?? run.stderr}`);
  return JSON.parse(run.stdout);
}

function describe(o) {
  if (o.unsupported) return 'not simulated';
  if (o.realClock) return 'unset';
  if (o.exit !== 0) return 'exit 1';
  return `${o.stamp} ${o.file}`;
}

function expected(py) {
  if (py === 'unset') return 'unset';
  if (py === null || py === 'crash') return 'exit 1';
  return `${py} memory-staleness-${py.slice(0, 10)}.md`;
}

let failed = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  ok ${label}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL ${label}\n    ${error.message.split('\n').join('\n    ')}`);
  }
}

const inputs = corpus();
const oracle = pythonAnswers(inputs);

for (const [name, file] of PAGES) {
  const page = loadPage(file);

  for (const raw of ISSUE_INPUTS) {
    check(`[${name}] ${raw} is reported under 2026-05-20`, () => {
      const o = page.answer(raw);
      assert.equal(o.exit, 0, `page says ${describe(o)}`);
      assert.equal(o.file, 'memory-staleness-2026-05-20.md');
      assert.match(page.shown(raw), /memory-staleness-2026-05-20\.md/);
    });
    check(`[${name}] ${raw} has a preset button and a recorded real run`, () => {
      const html = readFileSync(join(root, file), 'utf8');
      assert.ok(html.includes(`data-v="${raw}"`), 'no preset button');
      assert.ok(page.table.some((row) => row.includes(`<code>${raw}</code>`)), 'no row in the self-check table');
    });
  }

  check(`[${name}] every recorded real run matches the simulator`, () => {
    assert.ok(page.table.length >= 18, `only ${page.table.length} rows`);
    assert.equal(page.summary, `${page.table.length}/${page.table.length} rows match real script runs.`);
  });

  check(`[${name}] supported forms are simulated, not declined`, () => {
    const declined = MUST_SIMULATE.filter((raw) => page.answer(raw).unsupported);
    assert.deepEqual(declined, []);
  });

  check(`[${name}] unsupported forms are identified on screen`, () => {
    for (const raw of MUST_DECLARE_UNSUPPORTED) {
      assert.ok(page.answer(raw).unsupported, `${raw}: page says ${describe(page.answer(raw))}`);
      assert.match(page.shown(raw), /not simulated/, raw);
    }
  });

  check(`[${name}] no input gets an answer that differs from Python`, () => {
    const wrong = [];
    let claimedParses = 0;
    inputs.forEach((raw, i) => {
      const o = page.answer(raw);
      if (o.unsupported) return;
      if (o.exit === 0 && !o.realClock) claimedParses += 1;
      if (describe(o) !== expected(oracle[i])) {
        wrong.push(`${JSON.stringify(raw)}: page ${describe(o)}, python ${expected(oracle[i])}`);
      }
    });
    assert.ok(claimedParses > 1000, `only ${claimedParses} parsed claims, the comparison proves too little`);
    assert.equal(wrong.length, 0, `${wrong.length} of ${inputs.length} differ:\n${wrong.slice(0, 12).join('\n')}`);
  });
}

if (failed > 0) {
  console.log(`staleness playground dates: ${failed} check(s) FAILED`);
  process.exit(1);
}
console.log(`staleness playground dates: all checks passed (${inputs.length} inputs compared with Python)`);
