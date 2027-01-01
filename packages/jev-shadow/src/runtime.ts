/** Shared offline journal format and validation. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { allowedKeys, nonEmpty, required, validateJevShadow } from './validate.mjs';

export { validateJevShadow };

export type EmitResult = Readonly<{ enabled: boolean; appended: boolean; duplicate: boolean; path: string | null }>;
export type ReplayResult = Readonly<{ path: string; rows: readonly Record<string, unknown>[]; malformed: number }>;

export const JEV_SHADOW_CONTRACT_KEYS = Object.freeze([...allowedKeys].sort());
const segment = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const lockRetryMs = 8;
const lockRetries = 250;

// This is intentionally duplicated as data in contract.ts. The package test
// asserts their canonical hash equality.
const contractArtifact = {
  schema_version: 1,
  required,
  harnesses: ['claude-code', 'codex', 'cursor', 'devin', 'pi', 'agy', 'gemini', 'grok', 'platform'],
  invariants: [
    'null values require unknown_reason[field]',
    'failed or unobserved incumbent requires agree=null',
    'incumbent_origin=not_run requires incumbent_pick=null and incumbent_pick_reason',
    'selected execution is not an independent incumbent comparison',
  ],
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export const JEV_SHADOW_CONTRACT_SHA256 = sha256(JSON.stringify(canonical(contractArtifact)));
export const eventSha256 = (record: Record<string, unknown>): string => sha256(JSON.stringify(canonical(record)));

function safeSegment(value: string, label: string): string {
  if (!segment.test(value) || value === '.' || value === '..') throw new Error(`Unsafe ${label} segment`);
  return value;
}

async function safeDirectory(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error('JEV_SHADOW_ROOT must be an absolute path');
  const absolute = resolve(path);
  const parsed = parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe JEV_SHADOW_ROOT component: ${current}`);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try { await mkdir(current, { mode: 0o700 }); } catch (mkdirError: unknown) {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
      }
      const created = await lstat(current);
      if (created.isSymbolicLink() || !created.isDirectory()) throw new Error(`Unsafe JEV_SHADOW_ROOT component: ${current}`);
    }
  }
  const resolved = await realpath(absolute);
  if (resolved !== absolute) throw new Error('JEV_SHADOW_ROOT resolves through a symlink');
  const finalStat = await lstat(absolute);
  if ((finalStat.mode & 0o077) !== 0) throw new Error(`Insecure JEV_SHADOW_ROOT permissions: ${absolute}`);
  return absolute;
}

async function journalPath(root: string, row: Record<string, unknown>): Promise<string> {
  const namespace = safeSegment(String(row.namespace), 'namespace');
  const harness = safeSegment(String(row.harness), 'harness');
  const session = typeof row.session_id === 'string' ? `session-${sha256(row.session_id)}` : 'session-unknown';
  let directory = root;
  for (const part of [namespace, harness, session]) {
    directory = join(directory, part);
    await safeDirectory(directory);
  }
  const journal = join(directory, 'journal.jsonl');
  try {
    const stat = await lstat(journal);
    if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error(`Unsafe journal: ${journal}`);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return journal;
}

const delay = (milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds));

async function acquireLock(lock: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < lockRetries; attempt++) {
    try {
      const handle = await open(lock, 'wx', 0o600);
      const token = `${process.pid}:${createHash('sha256').update(`${process.pid}:${Date.now()}:${Math.random()}`).digest('hex')}`;
      await handle.writeFile(token, 'utf8');
      await handle.close();
      return async () => {
        let current: string;
        try { current = await readFile(lock, 'utf8'); } catch { return; }
        if (current !== token) throw new Error('Jev shadow lock ownership changed; refusing to remove it');
        await rm(lock, { force: true });
      };
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let stat;
      try { stat = await lstat(lock); } catch (statError: unknown) {
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw statError;
      }
      if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error(`Unsafe journal lock: ${lock}`);
      await delay(lockRetryMs);
    }
  }
  throw new Error('Timed out waiting for Jev shadow journal lock; preserve it for explicit recovery');
}

/**
 * Appends exactly once for an identical canonical row. With no JEV_SHADOW_ROOT
 * there is no directory probing, write, model call, queue, or network action.
 */
export async function emitJevShadow(record: Record<string, unknown>, root = process.env.JEV_SHADOW_ROOT): Promise<EmitResult> {
  if (!root) return { enabled: false, appended: false, duplicate: false, path: null };
  // Freeze the caller-visible input before the first await. A hook wrapper may
  // reuse and mutate its payload object while an async append is in flight.
  const snapshot = JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
  const errors = validateJevShadow(snapshot);
  if (errors.length) throw new Error(`Invalid Jev shadow record: ${errors.join(',')}`);
  const safeRoot = await safeDirectory(root);
  const journal = await journalPath(safeRoot, snapshot);
  const release = await acquireLock(`${journal}.lock`);
  try {
    let fingerprints = new Set<string>();
    let partialSuffix = false;
    try {
      const handle = await open(journal, constants.O_RDONLY | constants.O_NOFOLLOW);
      const prior = await handle.readFile('utf8');
      await handle.close();
      partialSuffix = prior.length > 0 && !prior.endsWith('\n');
      for (const line of prior.split('\n')) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line) as Record<string, unknown>;
          fingerprints.add(eventSha256(row));
        } catch { /* Replay reports malformed lines; never overwrite evidence. */ }
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const fingerprint = eventSha256(snapshot);
    if (fingerprints.has(fingerprint)) return { enabled: true, appended: false, duplicate: true, path: journal };
    const handle = await open(journal, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(`${partialSuffix ? '\n' : ''}${JSON.stringify(snapshot)}\n`, 'utf8'); } finally { await handle.close(); }
    return { enabled: true, appended: true, duplicate: false, path: journal };
  } finally { await release(); }
}

export async function replayJevShadow(path: string): Promise<ReplayResult> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error(`Unsafe journal: ${path}`);
  const rows: Record<string, unknown>[] = [];
  let malformed = 0;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const contents = await handle.readFile('utf8');
  await handle.close();
  for (const line of contents.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line) as Record<string, unknown>); } catch { malformed++; }
  }
  return { path, rows, malformed };
}

/** A safe, unknown-only Codex observation. It intentionally excludes hook stdin fields. */
export function createPassiveRecord(input: { namespace: string; producer: string; event: string; session_id?: unknown }): Record<string, unknown> {
  const session = nonEmpty(input.session_id) ? input.session_id : null;
  const event = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse'].includes(input.event) ? input.event : 'Unknown';
  const unknown_reason: Record<string, string> = {
    prompt_id: 'native_prompt_id_unproved', router: 'route_identity_unproved',
    jev_pick: 'zero_credit_no_inference', jev_confidence: 'zero_credit_no_inference', floor: 'no_frozen_floor',
  };
  if (session === null) unknown_reason.session_id = 'session_id_unobserved';
  return {
    schema_version: 1, namespace: input.namespace, producer: input.producer, seam: `codex-passive:${event}`, mode: 'shadow',
    // This is an observation ID, deliberately not a fabricated prompt ID. A
    // repeated opaque hook cannot be proven to be a replay, so preserve it.
    decision_id: `codex-observation:${randomUUID()}`, phase: 'unobserved', harness: 'codex',
    session_id: session, prompt_id: null, router: null, jev_pick: null, jev_confidence: null,
    incumbent_pick: { status: 'unobserved', choice: null, reason: 'codex_hook_payload_unproved' },
    agree: null, floor: null, decided_by: 'unknown', unknown_reason, incumbent_origin: 'unobserved',
    selected_pick: null, selected_by: 'unknown',
  };
}
