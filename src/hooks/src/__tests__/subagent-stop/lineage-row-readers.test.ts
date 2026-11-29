/**
 * #5466: a lineage row is written when an agent STOPS. Every hook that reads
 * subagent-spawns.jsonl treats a row as a spawn, so each one must skip lineage
 * rows, or a finished agent reads as a new or still running one.
 *
 * Real filesystem. Each case has only lineage rows inside the window the hook
 * looks at, plus the spawn rows the hook is meant to see.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The task-done prompt only reaches its quiescence check near the context
// ceiling; the measurement itself is covered in transcript-context.test.ts.
vi.mock('../../lib/transcript-context.js', () => ({
  readMeasuredContextTokens: vi.fn(() => 100_000_000),
}));

import { contextGate } from '../../subagent-start/context-gate.js';
import { agentWatchdog } from '../../subagent-stop/watchdog.js';
import { preCompactGuard } from '../../lifecycle/pre-compact-guard.js';
import { preCompactTaskDonePrompt } from '../../lifecycle/pre-compact-task-done-prompt.js';
import type { HookInput } from '../../types.js';

const SESSION = 'session-lineage-readers';
const MINUTE = 60 * 1000;
let project = '';
let log = '';
const saved: Record<string, string | undefined> = {};
const ENV = ['CLAUDE_PROJECT_DIR', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ALLOW_COMPACT_DURING_AGENTS', 'ORK_NO_PRECOMPACT_PROMPT'];

const at = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();

const lineage = (n: number, msAgo: number): string =>
  JSON.stringify({
    timestamp: at(msAgo),
    source: 'lineage',
    agent_id: `stopped-${n}`,
    session_id: SESSION,
    tool_use_id: `toolu_${n}`,
    spawn_depth: 1,
  });

const startRow = (id: string, msAgo: number): string =>
  JSON.stringify({ timestamp: at(msAgo), source: 'start', subagent_type: 'Explore', agent_id: id, session_id: SESSION });

const writeLog = (lines: string[]): void => writeFileSync(log, `${lines.join('\n')}\n`);

const many = (count: number, msAgo: number): string[] => Array.from({ length: count }, (_, i) => lineage(i, msAgo));

const base = (over: Partial<HookInput> = {}): HookInput =>
  ({ tool_name: '', session_id: SESSION, tool_input: {}, ...over }) as HookInput;

beforeEach(() => {
  for (const key of ENV) saved[key] = process.env[key];
  project = mkdtempSync(join(tmpdir(), 'ork-lineage-readers-'));
  mkdirSync(join(project, '.claude', 'logs'), { recursive: true });
  log = join(project, '.claude', 'logs', 'subagent-spawns.jsonl');
  process.env.CLAUDE_PROJECT_DIR = project;
  process.env.CLAUDE_SESSION_ID = SESSION;
  delete process.env.CLAUDE_CODE_ALLOW_COMPACT_DURING_AGENTS;
  delete process.env.ORK_NO_PRECOMPACT_PROMPT;
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  for (const key of ENV) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe('lineage rows are not spawns', () => {
  test('context-gate does not count them against the spawn limits', () => {
    writeLog(many(20, 0));

    const result = contextGate(base({ tool_input: { subagent_type: 'Explore', run_in_background: true } }));

    expect(result.systemMessage).toBeUndefined();
  });

  test('context-gate still sees the spawns behind a run of lineage rows', () => {
    writeLog([...Array.from({ length: 14 }, (_, i) => startRow(`live-${i}`, MINUTE)), ...many(20, 0)]);

    const result = contextGate(base({ tool_input: { subagent_type: 'Explore', run_in_background: true } }));

    expect(result.systemMessage).toMatch(/Too many background agents/);
  });

  test('watchdog does not report a finished agent as hung', () => {
    writeLog(many(3, 15 * MINUTE));

    const result = agentWatchdog(base({ agent_id: 'someone-else' }));

    expect(result.systemMessage).toBeUndefined();
  });

  test('watchdog still reports a hung spawn behind a run of lineage rows', () => {
    writeLog([startRow('hung-one', 15 * MINUTE), ...many(25, MINUTE)]);

    const result = agentWatchdog(base({ agent_id: 'someone-else' }));

    expect(result.systemMessage).toMatch(/CRITICAL: Agent "Explore"/);
  });

  test('pre-compact-guard does not block a manual compact for stopped agents', () => {
    writeLog(many(3, 0));

    const result = preCompactGuard(base({ trigger: 'manual' }));

    expect(result.continue).toBe(true);
    expect(result).not.toHaveProperty('decision');
  });

  test('pre-compact-guard still blocks for a live spawn behind lineage rows', () => {
    writeLog([startRow('live-one', MINUTE), ...many(25, 0)]);

    const result = preCompactGuard(base({ trigger: 'manual' }));

    expect(result).toMatchObject({ decision: 'block' });
  });

  test('the task-done prompt stays quiescent when only agents stopped recently', () => {
    writeLog([startRow('old-one', 30 * MINUTE), ...many(12, 0)]);

    preCompactTaskDonePrompt(base({ trigger: 'manual', project_dir: project }));

    const telemetry = join(project, '.claude', 'telemetry', 'pre-compact-decisions.jsonl');
    expect(existsSync(telemetry)).toBe(true);
    const row = JSON.parse(readFileSync(telemetry, 'utf8').trim().split('\n').pop() as string) as {
      signals: { quiescent: boolean };
    };
    expect(row.signals.quiescent).toBe(true);
  });
});
