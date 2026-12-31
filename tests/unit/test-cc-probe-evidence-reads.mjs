#!/usr/bin/env node
/**
 * The contract probe downloads a docs page. That is outside input: these arms
 * serve hostile versions from a local server and run the real script against it. No external network: a preload sends the
 * script's fetch calls to 127.0.0.1 and keeps every option it passes, so
 * redirect handling and streaming are the real thing.
 *
 * Each fault arm pairs with a control that serves the same content unharmed.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = join(REPO, 'tests/fixtures/cc-probe-sdk');
const CASE_MS = 90_000;
const MB = 1024 * 1024;

const work = mkdtempSync(join(tmpdir(), 'ork-evidence-reads-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const tree = join(work, 'tree');
mkdirSync(join(tree, 'scripts'), { recursive: true });
cpSync(join(REPO, 'scripts/check-model-pricing-tiers.mjs'), join(tree, 'scripts/check-model-pricing-tiers.mjs'));
cpSync(join(REPO, 'scripts/lib'), join(tree, 'scripts/lib'), { recursive: true });
cpSync(join(FIXTURES, 'pricing/models.vocab.json'), join(tree, 'scripts/lib/models.vocab.json'));

const page = readFileSync(join(FIXTURES, 'pricing/page.md'));

// What the server does for the next run, and how much of a stream it sent.
let serve;
let sent = 0;
const server = createServer((req, res) => {
  sent = 0;
  if (req.url === '/elsewhere') return void res.end(serve.target);
  // An error or redirect answer whose body never ends.
  if (serve.stall) return void res.writeHead(serve.stall, { location: '/elsewhere' }).write('unfinished');
  if (serve.redirect) return void res.writeHead(302, { location: '/elsewhere' }).end();
  if (!serve.padTo) return void res.end(serve.body);
  // Chunked, no Content-Length: the client has to count what arrives.
  const chunk = Buffer.alloc(MB / 4, '\n');
  res.write(serve.body);
  const pump = () => {
    while (!res.destroyed) {
      if (sent >= serve.padTo) return void res.end();
      sent += chunk.length;
      if (!res.write(chunk)) return void res.once('drain', pump);
    }
  };
  res.on('error', () => {});
  pump();
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;
const preload = join(work, 'preload.mjs');
writeFileSync(
  preload,
  `const real = globalThis.fetch;\nglobalThis.fetch = (url, init) => real(${JSON.stringify(origin)} + new URL(url).pathname, init);\n`,
);

function run(script, env = {}, signal = AbortSignal.timeout(CASE_MS)) {
  return new Promise((ok) => {
    const child = execFile(
      process.execPath,
      ['--import', preload, `scripts/${script}`, '--check'],
      {
        cwd: tree,
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * MB,
        env: { PATH: process.env.PATH, HOME: work, TMPDIR: work, ...env },
      },
      (err, stdout, stderr) => ok(err?.code === 'ABORT_ERR'
        ? { rc: null, out: `${script} timed out\n${stdout}${stderr}` }
        : { rc: child.exitCode, out: stdout + stderr }),
    );
  });
}
const pricing = (s) => ((serve = s), run('check-model-pricing-tiers.mjs'));

let pass = 0;
let fail = 0;
function check(label, ok, r) {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${label} (exit ${r.rc})`);
  if (!ok) console.log(r.out.slice(0, 600).replace(/^/gm, '      '));
}
const blind = (r) => r.rc === 2 && /CANNOT[- ]OBSERVE/.test(r.out);

console.log('contract probe evidence reads');

// A probe that stalls must fail the case, even if it would later exit 2.
writeFileSync(join(tree, 'scripts/stall.mjs'), 'setTimeout(() => process.exit(2), 30_000);');
const stalled = await run('stall.mjs', {}, AbortSignal.timeout(250));
check('a stuck probe times out without counting as a refusal',
  stalled.rc === null && stalled.out.includes('stall.mjs timed out') && !blind(stalled), stalled);

// A refused answer must not hold the script open until the server gives up.
const STALL_LIMIT_MS = 10_000;
const stalledAnswer = (script, status) =>
  ((serve = { stall: status }), run(script, {}, AbortSignal.timeout(STALL_LIMIT_MS)));
let r;
for (const [kind, status] of [['HTTP error', 503], ['redirect', 302]]) {
  r = await stalledAnswer('check-model-pricing-tiers.mjs', status);
  check(`pricing page ${kind} with an unfinished body is refused at once`, blind(r) && r.out.includes(`HTTP ${status}`), r);
}

// ── Pricing page ───────────────────────────────────────────────────────────
r = await pricing({ body: page });
check('control: a clean pricing page passes', r.rc === 0, r);

r = await pricing({ redirect: true, target: page });
check('pricing page redirect is refused', blind(r), r);

r = await pricing({ body: page, padTo: 96 * MB });
check(`pricing page stream is cut at the cap: server sent ${sent / MB} of 96 MB`, blind(r) && sent < 48 * MB, r);

server.closeAllConnections();
server.close();
console.log(`\ncontract probe evidence reads: ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
