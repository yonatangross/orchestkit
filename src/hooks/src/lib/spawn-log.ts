/**
 * `.claude/logs/subagent-spawns.jsonl`: path, per-agent row claims, and the
 * node-backed I/O of the SubagentStop lineage writer (#5171, #5466).
 */

import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bufferWrite } from './analytics-buffer.js';

export function spawnLogPath(projectDir: string): string {
  return join(projectDir, '.claude', 'logs', 'subagent-spawns.jsonl');
}

/** Directory of per-agent row claims, next to the spawn log. */
export function claimsDir(trackingLog: string): string {
  return join(dirname(trackingLog), 'spawn-claims');
}

/**
 * Claim the one row of a kind an agent_id may have (#5171, #5464 review).
 * `agent` is the start row, `lineage` the stop-time lineage row.
 *
 * A background parent that wakes fires SubagentStart (and later SubagentStop)
 * again for the same agent_id, and two such hooks can overlap. The claim is a
 * file created with 'wx', which fails when the file exists: an atomic unique
 * key on the child id, with no lock to wait on, time out or take over. Returns
 * false only when the claim already exists; any other error fails open (the
 * row is written).
 */
export function claimSpawnRow(
  trackingLog: string,
  sessionId: string,
  agentId: string,
  kind: 'agent' | 'lineage',
): boolean {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');
  try {
    mkdirSync(claimsDir(trackingLog), { recursive: true });
  } catch {
    // mkdir throws EEXIST too (a file sits at the path): not a taken claim.
    return true;
  }
  try {
    closeSync(openSync(join(claimsDir(trackingLog), `${safe(sessionId)}.${kind}.${safe(agentId)}`), 'wx'));
    return true;
  } catch (err) {
    return !(err && typeof err === 'object' && (err as { code?: string }).code === 'EEXIST');
  }
}

/**
 * Drop `source: "lineage"` rows. They are written when an agent STOPS (#5466),
 * so a reader that treats every row as a spawn would count a finished agent as
 * a new or still running one. Filter BEFORE slicing the last N lines, or
 * lineage rows push real spawns out of the window.
 *
 * The match is on the raw line: inside a JSON string every quote is escaped,
 * so this unescaped text can only be the row's own `source` field.
 */
export function dropLineageLines(lines: string[]): string[] {
  return lines.filter((line) => !line.includes('"source":"lineage"'));
}

/** I/O the lineage handler is given, so the handler itself owns none. */
export interface LineageDeps {
  /** File text, or null when it is missing or unreadable. */
  readText(path: string): string | null;
  claim(trackingLog: string, sessionId: string, agentId: string): boolean;
  hasRow(trackingLog: string, sessionId: string, agentId: string): boolean;
  append(trackingLog: string, line: string): void;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** True when the log already holds this agent's lineage row (claim pruned). */
function hasLineageRow(trackingLog: string, sessionId: string, agentId: string): boolean {
  return (readText(trackingLog) ?? '').split('\n').some((line) => {
    if (!line.includes('"source":"lineage"')) return false;
    try {
      const row = JSON.parse(line) as { session_id?: unknown; agent_id?: unknown };
      return row.session_id === sessionId && row.agent_id === agentId;
    } catch {
      return false;
    }
  });
}

export const nodeLineageDeps: LineageDeps = {
  readText,
  claim: (trackingLog, sessionId, agentId) => claimSpawnRow(trackingLog, sessionId, agentId, 'lineage'),
  hasRow: hasLineageRow,
  append: (trackingLog, line) => bufferWrite(trackingLog, line),
};
