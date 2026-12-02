/**
 * lib/spawn-log: the spawn log's row filter, per-agent claims and the
 * lineage writer's node-backed I/O (#5466). Real filesystem.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { claimsDir, claimSpawnRow, dropLineageLines, nodeLineageDeps, spawnLogPath } from '../../lib/spawn-log.js';

let project = '';
let log = '';

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'ork-spawn-log-'));
  log = spawnLogPath(project);
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe('dropLineageLines', () => {
  test('drops lineage rows and keeps spawn rows', () => {
    const start = JSON.stringify({ source: 'start', agent_id: 'a' });
    const pretool = JSON.stringify({ source: 'pretool' });
    const lineage = JSON.stringify({ source: 'lineage', agent_id: 'a' });

    expect(dropLineageLines([start, lineage, pretool, 'not json'])).toEqual([start, pretool, 'not json']);
  });

  test('keeps a spawn row whose description quotes the lineage field', () => {
    const quoting = JSON.stringify({ source: 'pretool', description: 'grep for "source":"lineage" rows' });

    expect(dropLineageLines([quoting])).toEqual([quoting]);
  });
});

describe('claimSpawnRow', () => {
  test('one claim per agent and kind', () => {
    expect(claimSpawnRow(log, 's', 'a', 'agent')).toBe(true);
    expect(claimSpawnRow(log, 's', 'a', 'agent')).toBe(false);
    expect(claimSpawnRow(log, 's', 'a', 'lineage')).toBe(true);
    expect(claimSpawnRow(log, 's', 'a', 'lineage')).toBe(false);
    expect(claimSpawnRow(log, 's', 'b', 'lineage')).toBe(true);
  });

  test('ids with path characters stay inside the claims directory', () => {
    expect(claimSpawnRow(log, '../../s', '../a', 'lineage')).toBe(true);

    expect(readdirSync(claimsDir(log))).toEqual(['______s.lineage.___a']);
  });

  test('fails open when the claims directory cannot be made', () => {
    nodeLineageDeps.claim(log, 's', 'a');
    rmSync(claimsDir(log), { recursive: true });
    writeFileSync(claimsDir(log), 'a file where the directory should be');

    expect(claimSpawnRow(log, 's', 'a', 'lineage')).toBe(true);
  });
});

describe('nodeLineageDeps', () => {
  test('readText is null for a missing file', () => {
    expect(nodeLineageDeps.readText(join(project, 'nope.json'))).toBeNull();
  });

  test('hasRow matches only the lineage row of that session and agent', () => {
    nodeLineageDeps.claim(log, 's', 'a');
    nodeLineageDeps.append(
      log,
      `${JSON.stringify({ source: 'start', session_id: 's', agent_id: 'a' })}\n{"source":"lineage", broken\n`,
    );
    expect(nodeLineageDeps.hasRow(log, 's', 'a')).toBe(false);

    nodeLineageDeps.append(log, `${JSON.stringify({ source: 'lineage', session_id: 's', agent_id: 'a' })}\n`);

    expect(nodeLineageDeps.hasRow(log, 's', 'a')).toBe(true);
    expect(nodeLineageDeps.hasRow(log, 's', 'b')).toBe(false);
    expect(nodeLineageDeps.hasRow(log, 'other', 'a')).toBe(false);
  });
});
