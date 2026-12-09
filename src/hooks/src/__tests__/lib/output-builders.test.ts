import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { rotateLogFile } from '../../lib/log.js';
import * as out from '../../lib/output.js';
import { getStateFilePath, readSessionState, repoSlugFromCwd, stateRootDir, writeSessionStateAtomic } from '../../lib/session-state.js';
import type { HookInput } from '../../types.js';

const dir = mkdtempSync(join(tmpdir(), 'ork-lib-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('verdict builders', () => {
  it.each([
    ['outputDeny', 'deny'],
    ['outputAsk', 'ask'],
    ['outputDefer', 'defer'],
  ] as const)('%s carries its decision and reason', (name, decision) => {
    const result = out[name]('why');
    expect(result.hookSpecificOutput?.permissionDecision).toBe(decision);
    expect(JSON.stringify(result)).toContain('why');
  });

  it.each(['outputStopBlock', 'outputPostToolBlock', 'outputConfigChangeBlock', 'outputElicitationBlock'] as const)('%s blocks without stopping the session', (name) => {
    const result = out[name]('why');
    expect(JSON.stringify(result)).toContain('why');
    expect(result.continue).not.toBe(false);
  });

  it.each(['outputStopSession', 'outputDenyAndStop'] as const)('%s halts the session', (name) => {
    expect(out[name]('why').continue).toBe(false);
  });

  it.each(['outputSilentSuccess', 'outputSilentAllow', 'outputPermissionRequestAllow'] as const)('%s lets the call go on', (name) => {
    expect(out[name]().continue).toBe(true);
  });

  it.each(['outputError', 'outputWarning', 'outputPreToolAdvisory', 'outputPreToolModelHint', 'outputPromptContext', 'outputSessionStartContext', 'outputTerminalSequence'] as const)('%s carries its text', (name) => {
    expect(JSON.stringify(out[name]('hello'))).toContain('hello');
  });

  it('keeps updated input, context and title', () => {
    expect(out.outputWithUpdatedInput({ a: 1 }).hookSpecificOutput?.updatedInput).toEqual({ a: 1 });
    expect(JSON.stringify(out.outputPromptContextWithTitle('ctx', 'title'))).toContain('title');
    expect(out.extractContext(out.outputPromptContext('ctx'))).toBe('ctx');
  });

  it('has small text helpers', () => {
    expect(out.normalizeLineEndings('a\r\nb')).toBe('a\nb');
    expect(out.normalizeCommand('a \\\n b')).toBe('a b');
    expect(new RegExp(out.escapeRegex('a.b')).test('axb')).toBe(false);
    expect(out.fnv1aHash('x')).toBe(out.fnv1aHash('x'));
    expect(out.estimateTokenCount('word '.repeat(20))).toBeGreaterThan(0);
    expect(out.lineContainsAll('a b\nc', 'a', 'b')).toBe(true);
    expect(out.lineContainsAllCI('A b', 'a', 'B')).toBe(true);
    expect(out.wrapAt('aaaa bbbb', 4)).toContain('\n');
    expect(out.getField<string>({ tool_input: { command: 'ls' } } as unknown as HookInput, 'tool_input.command')).toBe('ls');
  });
});

describe('log rotation and session state', () => {
  it('rotates a log past its size', () => {
    const log = join(dir, 'hooks.log');
    writeFileSync(log, 'x'.repeat(100));
    rotateLogFile(log, 10);
    expect(() => readFileSync(log)).toThrow();
  });

  it('round trips session state', () => {
    const path = getStateFilePath(repoSlugFromCwd(dir), 's1', dir);
    expect(readSessionState(path)).toBeNull();
    expect(writeSessionStateAtomic(path, { session_id: 's1' } as never)).toBe(true);
    expect(readSessionState(path)).not.toBeNull();
    expect(stateRootDir(dir).startsWith(dir)).toBe(true);
  });
});
