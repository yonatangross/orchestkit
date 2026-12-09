#!/usr/bin/env node
// Tests for the alembic-rescue scripts moved into the database-patterns skill.
// Covers the idempotent rewrite (positive and negative cases), the migration
// generator, the map script's refusal when alembic fails, and a mutation run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DIR = join(ROOT, 'src/skills/database-patterns/scripts/alembic-rescue');
const GEN = join(DIR, 'generate-idempotent-sql.py');
const MIG = join(DIR, 'sql-to-migration.py');
const MAP = join(DIR, 'map-tables-to-migrations.sh');
const tmp = mkdtempSync(join(tmpdir(), 'alembic-rescue-'));
let passed = 0;

function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}\n${err.message}`);
    rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
}

// Run _make_idempotent from a script file on the given SQL text.
function rewrite(script, sql) {
  const py = [
    'import importlib.util, sys',
    'spec = importlib.util.spec_from_file_location("gen", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'sys.stdout.write(m._make_idempotent(sys.stdin.read()))',
  ].join('\n');
  const r = spawnSync('python3', ['-I', '-c', py, script], { input: sql, encoding: 'utf8' });
  assert.equal(r.status, 0, `python failed: ${r.stderr}`);
  return r.stdout;
}

const SQL = [
  'BEGIN;',
  '-- Running upgrade abc -> def',
  'CREATE TABLE widgets (id INTEGER NOT NULL);',
  'CREATE UNIQUE INDEX ix_w ON widgets (id);',
  "CREATE TYPE color AS ENUM ('red', 'blue');",
  'ALTER TABLE widgets ADD COLUMN note TEXT;',
  'ALTER TABLE widgets ADD CONSTRAINT fk FOREIGN KEY (id) REFERENCES other (id);',
  'ALTER TABLE widgets ALTER COLUMN id SET NOT NULL;',
  'DROP INDEX ix_old;',
  "UPDATE alembic_version SET version_num='def' WHERE alembic_version.version_num = 'abc';",
  'COMMIT;',
].join('\n');

const out = rewrite(GEN, SQL);

ok('CREATE TABLE gains IF NOT EXISTS', () => assert.match(out, /CREATE TABLE IF NOT EXISTS widgets/));
ok('CREATE UNIQUE INDEX gains IF NOT EXISTS', () => assert.match(out, /CREATE UNIQUE INDEX IF NOT EXISTS ix_w/));
ok('ADD COLUMN gains IF NOT EXISTS', () => assert.match(out, /ADD COLUMN IF NOT EXISTS note/));
ok('DROP INDEX gains IF EXISTS', () => assert.match(out, /DROP INDEX IF EXISTS ix_old;/));
ok('enum type wrapped for duplicate_object', () =>
  assert.match(out, /DO \$\$ BEGIN CREATE TYPE color AS ENUM \('red', 'blue'\); EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;/));
ok('constraint wrapped for duplicate_object', () =>
  assert.match(out, /DO \$\$ BEGIN ALTER TABLE widgets ADD CONSTRAINT|DO \$\$ BEGIN ALTER TABLE widgets ADD FOREIGN KEY/));
ok('SET NOT NULL wrapped for others', () =>
  assert.match(out, /SET NOT NULL; EXCEPTION WHEN others THEN NULL; END \$\$;/));
ok('BEGIN, COMMIT and alembic_version update are dropped', () => {
  assert.doesNotMatch(out, /^BEGIN;$/m);
  assert.doesNotMatch(out, /^COMMIT;$/m);
  assert.doesNotMatch(out, /UPDATE alembic_version/);
});
ok('the upgrade comment line is kept', () => assert.match(out, /-- Running upgrade abc -> def/));
ok('rewriting is stable: a second pass changes nothing', () => assert.equal(rewrite(GEN, out), out));
ok('negative: unrelated SQL passes through untouched', () => {
  const plain = 'SELECT 1;\nINSERT INTO t VALUES (1);';
  assert.equal(rewrite(GEN, plain), plain);
});

// Mutation: remove the CREATE TABLE rewrite, the same assertion must go red.
const src = readFileSync(GEN, 'utf8');
const anchor = 'r"CREATE TABLE IF NOT EXISTS \\1",';
ok('mutation anchor exists in the script', () => assert.ok(src.includes(anchor), 'anchor missing'));
const mutant = join(tmp, 'mutant.py');
writeFileSync(mutant, src.replace(anchor, 'r"CREATE TABLE \\1",'));
ok('mutant (no IF NOT EXISTS) fails the CREATE TABLE assertion', () => {
  const mutated = rewrite(mutant, SQL);
  assert.throws(() => assert.match(mutated, /CREATE TABLE IF NOT EXISTS widgets/));
});

// sql-to-migration: chains onto the single head and writes one file.
const versions = join(tmp, 'versions');
mkdirSync(versions, { recursive: true });
writeFileSync(join(versions, 'aaaaaaaaaaaa_first.py'),
  'revision = "aaaaaaaaaaaa"\ndown_revision = None\n');
const sqlFile = join(tmp, 'replay.sql');
writeFileSync(sqlFile, out);
const m = spawnSync('python3', ['-I', MIG, '--sql', sqlFile, '--message', 'catchup drift', '--versions-dir', versions], { encoding: 'utf8' });
ok('sql-to-migration exits 0', () => assert.equal(m.status, 0, m.stderr));
const files = readdirSync(versions).filter((f) => f.endsWith('catchup_drift.py'));
ok('sql-to-migration wrote exactly one catch-up file', () => assert.equal(files.length, 1));
const mig = readFileSync(join(versions, files[0]), 'utf8');
ok('migration chains onto the previous head', () => assert.match(mig, /down_revision[^\n]*aaaaaaaaaaaa/));
ok('migration carries the idempotent SQL', () => assert.match(mig, /CREATE TABLE IF NOT EXISTS widgets/));
ok('no HQ names in generated migration', () => assert.doesNotMatch(mig, /hq-ext|yonatan|hetzner/i));
const bad = spawnSync('python3', ['-I', MIG, '--sql', join(tmp, 'missing.sql'), '--message', 'x', '--versions-dir', versions], { encoding: 'utf8' });
ok('sql-to-migration refuses a missing SQL file', () => assert.notEqual(bad.status, 0));

// map script: a failing alembic must refuse with exit 5, never print "0 migrations needed".
const vdir = join(tmp, 'proj', 'alembic', 'versions');
mkdirSync(vdir, { recursive: true });
const mp = spawnSync('bash', [MAP, 'widgets'], {
  cwd: join(tmp, 'proj'),
  env: { ...process.env, ALEMBIC_CMD: 'false', ALEMBIC_RESCUE_DIR: join(tmp, 'work') },
  encoding: 'utf8',
});
ok('map script refuses (exit 5) when alembic history fails', () => assert.equal(mp.status, 5, `${mp.status} ${mp.stderr}`));
ok('map script names the failure', () => assert.match(mp.stderr, /alembic history FAILED/));

// Scrub: no HQ-only names left in the moved files.
for (const f of [GEN, MIG, MAP, join(ROOT, 'src/skills/database-patterns/references/alembic-rescue.md')]) {
  ok(`no HQ-only names in ${f.split('/').pop()}`, () =>
    assert.doesNotMatch(readFileSync(f, 'utf8'), /hq-ext|hetzner|yonatan|—/i));
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed`);
