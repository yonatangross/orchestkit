#!/usr/bin/env node
/**
 * The contract probe downloads an SDK tarball and a docs page. Both are
 * outside input: these arms serve hostile versions from a local server and
 * run the real scripts against it. No external network: a preload sends the
 * scripts' fetch calls to 127.0.0.1 and keeps every option they pass, so
 * redirect handling and streaming are the real thing.
 *
 * Each fault arm pairs with a control that serves the same content unharmed.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createGzip, gzipSync } from 'node:zlib';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = join(REPO, 'tests/fixtures/cc-probe-sdk');
const CASE_MS = 90_000;
const MB = 1024 * 1024;
const MARKER = 'SECRET_MARKER_TEXT';

const work = mkdtempSync(join(tmpdir(), 'ork-evidence-reads-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const tree = join(work, 'tree');
for (const d of ['scripts', 'src/hooks/bin', 'src/hooks/src/lib', 'spec']) mkdirSync(join(tree, d), { recursive: true });
for (const f of ['derive-cc-output-keys.mjs', 'check-model-pricing-tiers.mjs']) {
  cpSync(join(REPO, 'scripts', f), join(tree, 'scripts', f));
}
cpSync(join(REPO, 'scripts/lib'), join(tree, 'scripts/lib'), { recursive: true });
cpSync(join(FIXTURES, 'generated.mjs'), join(tree, 'src/hooks/bin/cc-output-keys.generated.mjs'));
cpSync(join(FIXTURES, 'spec.yml'), join(tree, 'spec/cc-output-keys.spec.yml'));
cpSync(join(FIXTURES, 'pricing/models.vocab.json'), join(tree, 'src/hooks/src/lib/models.vocab.json'));

const pkg = readFileSync(join(FIXTURES, 'sdk-clean/package.json'));
const dts = readFileSync(join(FIXTURES, 'sdk-clean/sdk.d.ts'));
const page = readFileSync(join(FIXTURES, 'pricing/page.md'));

/** One ustar entry. type: 0 file, 1 hard link, 2 symbolic link. */
function header(name, size, type = '0', link = '') {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write(link, 157);
  h.write('ustar\x0000', 257);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return h;
}
function entry(name, body, type, link) {
  return Buffer.concat([header(name, body.length, type, link), body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const tgz = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
const PKG = 'package/package.json';
const DTS = 'package/sdk.d.ts';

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
        env: { PATH: process.env.PATH, HOME: work, TMPDIR: work, CC_OUTPUT_KEYS_CLI_VERSION: '2.1.900', ...env },
      },
      (err, stdout, stderr) => ok(err?.code === 'ABORT_ERR'
        ? { rc: null, out: `${script} timed out\n${stdout}${stderr}` }
        : { rc: child.exitCode, out: stdout + stderr }),
    );
  });
}
const derive = (s, env) => ((serve = s), run('derive-cc-output-keys.mjs', env));
const pricing = (s) => ((serve = s), run('check-model-pricing-tiers.mjs'));

let pass = 0;
let fail = 0;
function check(label, ok, r) {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${label} (exit ${r.rc})`);
  if (!ok) console.log(r.out.slice(0, 600).replace(/^/gm, '      '));
}
const blind = (r) => r.rc === 2 && /CANNOT[- ]OBSERVE/.test(r.out) && !r.out.includes(MARKER);

console.log('contract probe evidence reads');

// ── SDK tarball ────────────────────────────────────────────────────────────
// A probe that stalls must fail the case, even if it would later exit 2.
writeFileSync(join(tree, 'scripts/stall.mjs'), 'setTimeout(() => process.exit(2), 30_000);');
const stalled = await run('stall.mjs', {}, AbortSignal.timeout(250));
check('a stuck probe times out without counting as a refusal',
  stalled.rc === null && stalled.out.includes('stall.mjs timed out') && !blind(stalled), stalled);

const good = tgz(entry(PKG, pkg), entry(DTS, dts));
let r = await derive({ body: good });
check('control: a clean tarball from the registry URL passes', r.rc === 0, r);

r = await derive({ body: good, padTo: 160 * MB });
check(`tarball stream is cut at the cap, not buffered whole: server sent ${sent / MB} of 160 MB`, blind(r) && sent < 80 * MB, r);

r = await derive({ redirect: true, target: good });
check('tarball redirect is refused', blind(r), r);

const secret = join(work, 'secret.txt');
writeFileSync(secret, `${MARKER}\n`);
r = await derive({ body: tgz(entry(PKG, Buffer.alloc(0), '2', secret), entry(DTS, dts)) });
check('symlinked package.json is refused and its target is not printed', blind(r), r);

writeFileSync(join(work, 'real.d.ts'), dts);
r = await derive({ body: tgz(entry(PKG, pkg), entry(DTS, Buffer.alloc(0), '2', join(work, 'real.d.ts'))) });
check('symlinked sdk.d.ts is refused even when its target is valid', blind(r), r);

r = await derive({ body: tgz(entry(PKG, pkg), entry('package/other', dts), entry(DTS, Buffer.alloc(0), '1', 'package/other')) });
check('hard-linked sdk.d.ts is refused', blind(r), r);

r = await derive({ body: tgz(entry(PKG, pkg), entry(DTS, Buffer.concat([dts, Buffer.alloc(40 * MB, '\n')]))) });
check('oversized sdk.d.ts in a small archive is refused', blind(r), r);

// One deadline covers both compression and the child. Synchronous gzip would
// block the timer and require several copies of the 160 MiB fixture.
async function checkUnpackCap() {
  const label = 'an archive that unpacks past the total cap is refused';
  const signal = AbortSignal.timeout(CASE_MS);
  const block = Buffer.alloc(MB);
  const chunks = [];
  try {
    await pipeline(
      [entry(PKG, pkg), entry(DTS, dts), header('package/pad', 160 * MB),
        ...Array(160).fill(block), Buffer.alloc(1024)],
      createGzip(),
      async (source) => { for await (const chunk of source) chunks.push(chunk); },
      { signal },
    );
  } catch (err) {
    if (!signal.aborted) throw err;
    return check(label, false, { rc: null, out: `fixture compression timed out after ${CASE_MS} ms` });
  }
  serve = { body: Buffer.concat(chunks) };
  const result = await run('derive-cc-output-keys.mjs', {}, signal);
  check(label, blind(result), result);
}
await checkUnpackCap();

// An archive inside the archive escapes the unpack cap, because bsdtar
// decompresses again on its own. The second form hides `ustar` at offset 257
// of the inner gzip header (its file name field), where a tar magic sits.
const inner = tgz(entry(PKG, pkg), entry(DTS, dts));
r = await derive({ body: gzipSync(inner) });
check('a gzip inside the gzip is refused', blind(r) && /not a plain npm archive/.test(r.out), r);
const name = Buffer.alloc(300, 'x');
name.write('ustar', 257 - 10);
name[299] = 0;
const head = Buffer.from(inner.subarray(0, 10));
head[3] |= 0x08;
const forged = Buffer.concat([head, name, inner.subarray(10)]);
if (forged.toString('latin1', 257, 262) !== 'ustar') throw new Error('forged header arm is not built as intended');
r = await derive({ body: gzipSync(forged) });
check('a gzip inside the gzip with a forged tar magic is refused', blind(r) && /not a plain npm archive/.test(r.out), r);

r = await derive({ body: gzipSync(Buffer.from('short')) });
check('an unpacked body shorter than a tar header is refused', blind(r) && /not a plain npm archive/.test(r.out), r);

r = await derive({ body: tgz(entry(PKG, Buffer.from(`${MARKER} {`)), entry(DTS, dts)) });
check('invalid package.json is refused without quoting it', blind(r), r);

r = await derive({ body: tgz(entry(PKG, Buffer.from(JSON.stringify({ version: MARKER, claudeCodeVersion: MARKER }))), entry(DTS, dts)) });
check('a version field that is not a version is refused without quoting it', blind(r), r);

r = await derive({ body: tgz(entry(PKG, Buffer.from(JSON.stringify({ version: MARKER, claudeCodeVersion: '2.1.900' }))), entry(DTS, dts)) });
check('a package version that is not a version is refused without quoting it', blind(r), r);

// The pinned directory goes through the same file checks.
const pinned = join(work, 'pinned');
mkdirSync(pinned);
symlinkSync(secret, join(pinned, 'package.json'));
writeFileSync(join(pinned, 'sdk.d.ts'), dts);
r = await derive({}, { CC_OUTPUT_KEYS_SDK_DIR: pinned });
check('symlinked package.json in CC_OUTPUT_KEYS_SDK_DIR is refused', blind(r), r);

// A refused answer must not hold the script open until the server gives up.
const STALL_LIMIT_MS = 10_000;
const stalledAnswer = (script, status) =>
  ((serve = { stall: status }), run(script, {}, AbortSignal.timeout(STALL_LIMIT_MS)));
for (const [what, script] of [
  ['tarball', 'derive-cc-output-keys.mjs'],
  ['pricing page', 'check-model-pricing-tiers.mjs'],
]) {
  for (const [kind, status] of [['HTTP error', 503], ['redirect', 302]]) {
    r = await stalledAnswer(script, status);
    check(`${what} ${kind} with an unfinished body is refused at once`, blind(r) && r.out.includes(`HTTP ${status}`), r);
  }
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
