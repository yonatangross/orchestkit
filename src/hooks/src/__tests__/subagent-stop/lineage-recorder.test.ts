/**
 * #5466 / #5171: subagent lineage at SubagentStop, read from CC's own
 * subagents/agent-<id>.meta.json.
 *
 * Real filesystem, driven through the registered SubagentStop dispatcher, so a
 * handler that exists but is not wired fails here too. The meta fixtures carry
 * the key names and value types measured on files written by CC 2.1.330 to
 * 2.1.332; every value is synthetic.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The dispatcher's other sinks write under the user's home. Silence them so
// this suite touches only its own temp project.
vi.mock('../../lib/analytics.js', () => ({
  appendAnalytics: vi.fn(),
  hashProject: vi.fn(() => 'pid'),
  getTeamContext: vi.fn(() => ({})),
}));
vi.mock('../../lib/session-tracker.js', () => ({ trackEvent: vi.fn() }));
vi.mock('../../lib/agent-attribution.js', () => ({
  appendLedgerEntry: vi.fn(),
  resolveAgentContext: vi.fn(() => null),
}));
vi.mock('../../subagent-stop/feedback-loop.js', () => ({
  feedbackLoop: vi.fn(() => ({ continue: true, suppressOutput: true })),
}));

import { unifiedSubagentStopDispatcher } from '../../subagent-stop/unified-dispatcher.js';
import { subagentValidator } from '../../subagent-start/subagent-validator.js';
import { isValidSubagentSpawnEntry } from '../../lib/telemetry-schemas.js';
import type { HookInput } from '../../types.js';

const SESSION = 'session-lineage-stop';
const CHILD = 'a1111111111111111';
const PARENT = 'a2222222222222222';

let project = '';
let transcripts = '';
let log = '';
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
const savedDisable = process.env.ORK_TELEMETRY_DISABLE;

/** A nested subagent's meta file, as CC writes it. */
const NESTED_META: Record<string, unknown> = {
  agentType: 'Explore',
  description: 'synthetic fixture task',
  toolUseId: 'toolu_fixture_nested',
  parentAgentId: PARENT,
  spawnDepth: 2,
  model: 'claude-haiku-5-5',
  pickedEffortModel: 'claude-haiku-5-5',
  isBuiltIn: true,
  requestShape: 'fixture',
  requestNonInteractive: true,
  finished: true,
};

/** A main-thread spawn: CC omits parentAgentId. */
const TOP_LEVEL_META: Record<string, unknown> = (() => {
  const { parentAgentId: _omitted, ...rest } = NESTED_META;
  return { ...rest, toolUseId: 'toolu_fixture_top', spawnDepth: 1 };
})();

const transcriptPath = (agentId: string): string => join(transcripts, `agent-${agentId}.jsonl`);
const metaPath = (agentId: string): string => join(transcripts, `agent-${agentId}.meta.json`);

function writeMeta(agentId: string, meta: unknown): void {
  writeFileSync(metaPath(agentId), typeof meta === 'string' ? meta : JSON.stringify(meta));
}

const stop = (agentId: string = CHILD, over: Partial<HookInput> = {}): HookInput => ({
  tool_name: '',
  hook_event: 'SubagentStop',
  session_id: SESSION,
  agent_id: agentId,
  agent_type: 'Explore',
  agent_transcript_path: transcriptPath(agentId),
  tool_input: {},
  ...over,
});

function rows(source = 'lineage'): Array<Record<string, unknown>> {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line: string) => JSON.parse(line) as Record<string, unknown>)
    .filter((row: Record<string, unknown>) => row.source === source);
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'ork-lineage-stop-'));
  transcripts = join(project, 'transcripts', SESSION, 'subagents');
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(transcriptPath(CHILD), '{"type":"assistant"}\n');
  log = join(project, '.claude', 'logs', 'subagent-spawns.jsonl');
  process.env.CLAUDE_PROJECT_DIR = project;
  delete process.env.ORK_TELEMETRY_DISABLE;
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  if (savedDisable === undefined) delete process.env.ORK_TELEMETRY_DISABLE;
  else process.env.ORK_TELEMETRY_DISABLE = savedDisable;
});

describe('SubagentStop lineage row (#5466)', () => {
  test('a nested agent records its parent, depth and tool_use_id', async () => {
    writeMeta(CHILD, NESTED_META);

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toEqual([
      {
        timestamp: expect.any(String),
        source: 'lineage',
        agent_id: CHILD,
        session_id: SESSION,
        tool_use_id: 'toolu_fixture_nested',
        parent_agent_id: PARENT,
        spawn_depth: 2,
      },
    ]);
    expect(isValidSubagentSpawnEntry(rows()[0])).toBe(true);
  });

  test.each([
    ['absent', TOP_LEVEL_META],
    ['null', { ...TOP_LEVEL_META, parentAgentId: null }],
  ])('a main-thread spawn with parentAgentId %s records depth 1 and no parent', async (_label, meta) => {
    writeMeta(CHILD, meta);

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ agent_id: CHILD, spawn_depth: 1, tool_use_id: 'toolu_fixture_top' });
    expect(rows()[0]).not.toHaveProperty('parent_agent_id');
  });

  test('a depth 1 agent that names a parent (a teammate spawn) keeps it', async () => {
    writeMeta(CHILD, { ...NESTED_META, spawnDepth: 1 });

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()[0]).toMatchObject({ parent_agent_id: PARENT, spawn_depth: 1 });
  });

  test('a repeated stop for one agent writes one row', async () => {
    writeMeta(CHILD, NESTED_META);

    await unifiedSubagentStopDispatcher(stop());
    await unifiedSubagentStopDispatcher(stop());
    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toHaveLength(1);
  });

  test('an existing lineage row is not repeated after its claim was pruned', async () => {
    writeMeta(CHILD, NESTED_META);
    await unifiedSubagentStopDispatcher(stop());
    rmSync(join(project, '.claude', 'logs', 'spawn-claims'), { recursive: true, force: true });

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toHaveLength(1);
  });

  test('the start claim does not block the lineage row of the same agent', async () => {
    writeMeta(CHILD, NESTED_META);
    subagentValidator({
      tool_name: '',
      hook_event: 'SubagentStart',
      session_id: SESSION,
      agent_id: CHILD,
      agent_type: 'Explore',
      tool_input: { subagent_type: 'Explore' },
    });

    await unifiedSubagentStopDispatcher(stop());

    expect(rows('start')).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  test('two agents each get their own row', async () => {
    writeMeta(CHILD, NESTED_META);
    writeMeta(PARENT, TOP_LEVEL_META);
    writeFileSync(transcriptPath(PARENT), '{"type":"assistant"}\n');

    await unifiedSubagentStopDispatcher(stop(CHILD));
    await unifiedSubagentStopDispatcher(stop(PARENT));

    expect(rows().map((r) => r.agent_id)).toEqual([CHILD, PARENT]);
  });
});

describe('SubagentStop lineage: nothing written rather than a guess', () => {
  const without = (key: string): Record<string, unknown> => {
    const copy = { ...NESTED_META };
    delete copy[key];
    return copy;
  };

  test('no meta file', async () => {
    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toEqual([]);
  });

  test.each([
    ['unparseable JSON', '{"toolUseId": "toolu_x", "spawnDepth": '],
    ['an empty file', ''],
    ['a JSON array', '[]'],
    ['JSON null', 'null'],
    ['an empty toolUseId', { ...NESTED_META, toolUseId: '' }],
    ['a numeric toolUseId', { ...NESTED_META, toolUseId: 7 }],
    ['no spawnDepth', without('spawnDepth')],
    ['a string spawnDepth', { ...NESTED_META, spawnDepth: '2' }],
    ['a fractional spawnDepth', { ...NESTED_META, spawnDepth: 1.5 }],
    ['spawnDepth 0 (an in-process teammate)', { ...TOP_LEVEL_META, spawnDepth: 0 }],
    ['a numeric parentAgentId', { ...NESTED_META, parentAgentId: 42 }],
    ['an empty parentAgentId', { ...NESTED_META, parentAgentId: '' }],
    ['a nested depth with no parent', without('parentAgentId')],
  ])('%s', async (_label, meta) => {
    writeMeta(CHILD, meta);

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toEqual([]);
  });

  // #5497: CC omits toolUseId from some meta files (a missing key, not an empty
  // string). Parent and depth are still the point of the row, so they are kept
  // and tool_use_id is left off.
  test('a nested agent whose meta has no toolUseId still records parent and depth', async () => {
    const meta = without('toolUseId');
    expect('toolUseId' in meta).toBe(false);
    writeMeta(CHILD, meta);

    await unifiedSubagentStopDispatcher(stop());

    const written = rows();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      source: 'lineage',
      agent_id: CHILD,
      parent_agent_id: PARENT,
      spawn_depth: 2,
    });
    expect('tool_use_id' in written[0]).toBe(false);
  });

  test('a main-thread spawn whose meta has no toolUseId records depth 1 without a parent', async () => {
    const { toolUseId: _omitted, ...meta } = TOP_LEVEL_META;
    writeMeta(CHILD, meta);

    await unifiedSubagentStopDispatcher(stop());

    const written = rows();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ source: 'lineage', agent_id: CHILD, spawn_depth: 1 });
    expect('tool_use_id' in written[0]).toBe(false);
    expect('parent_agent_id' in written[0]).toBe(false);
  });

  test('a failed first read does not use up the agent claim', async () => {
    writeMeta(CHILD, '{');
    await unifiedSubagentStopDispatcher(stop());
    writeMeta(CHILD, NESTED_META);

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toHaveLength(1);
  });

  test('a transcript path that names another agent is not attributed to this one', async () => {
    writeMeta(PARENT, TOP_LEVEL_META);

    await unifiedSubagentStopDispatcher(stop(CHILD, { agent_transcript_path: transcriptPath(PARENT) }));

    expect(rows()).toEqual([]);
  });

  test.each([
    ['no agent_transcript_path', { agent_transcript_path: undefined }],
    ['no agent_id', { agent_id: undefined }],
    ['a path that is not a .jsonl transcript', { agent_transcript_path: '/tmp/agent-a1111111111111111.txt' }],
  ])('%s', async (_label, over) => {
    writeMeta(CHILD, NESTED_META);

    await unifiedSubagentStopDispatcher(stop(CHILD, over));

    expect(rows()).toEqual([]);
  });

  test('ORK_TELEMETRY_DISABLE=1 writes nothing', async () => {
    writeMeta(CHILD, NESTED_META);
    process.env.ORK_TELEMETRY_DISABLE = '1';

    await unifiedSubagentStopDispatcher(stop());

    expect(rows()).toEqual([]);
  });
});
