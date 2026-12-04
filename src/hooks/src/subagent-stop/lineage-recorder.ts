/**
 * Lineage Recorder: SubagentStop (#5466, #5171)
 *
 * Appends one `source: "lineage"` row per agent to subagent-spawns.jsonl with
 * its parent and nesting depth, taken from Claude Code's own record:
 * `<session>/subagents/agent-<agent_id>.meta.json`, beside the transcript the
 * payload names in `agent_transcript_path`.
 *
 * Why at stop: SubagentStart carries no parent, and the meta file is absent
 * when it fires and present at SubagentStop (measured on CC 2.1.332).
 *
 * The meta file is UNDOCUMENTED and can change in any release. A missing file,
 * unparseable JSON, or a missing or wrongly typed `spawnDepth`/`parentAgentId`
 * writes nothing. Never a guess. `toolUseId` is optional (#5497): CC omits it
 * from some meta files, so the row then carries parent and depth without a
 * `tool_use_id` and cannot be joined to its PreToolUse row on that key. Runs inside subagent-stop/unified-dispatcher.
 */

import { basename } from 'node:path';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { getProjectDir, outputSilentSuccess } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import { type LineageDeps, nodeLineageDeps, spawnLogPath } from '../lib/spawn-log.js';

const HOOK_NAME = 'lineage-recorder';
const TRANSCRIPT_EXT = '.jsonl';

interface Lineage {
  toolUseId?: string;
  parentAgentId?: string;
  spawnDepth: number;
}

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * The meta file beside this agent's transcript. Null unless the transcript is
 * named after this agent_id, so another agent's record is never attributed.
 */
function metaPathFor(transcriptPath: string, agentId: string): string | null {
  if (basename(transcriptPath) !== `agent-${agentId}${TRANSCRIPT_EXT}`) return null;
  return `${transcriptPath.slice(0, -TRANSCRIPT_EXT.length)}.meta.json`;
}

/**
 * Validate the three fields. `parentAgentId` is absent (or null) for a spawn by
 * the main thread, which is only possible at depth 1: a deeper agent with no
 * parent is an incomplete record. Depth 0 (in-process teammates, measured) is
 * outside the log's 1-based depth, so it is not recorded.
 */
function parseLineage(text: string | null): Lineage | null {
  if (text === null) return null;
  let meta: unknown;
  try {
    meta = JSON.parse(text);
  } catch {
    return null;
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const { toolUseId, parentAgentId, spawnDepth } = meta as Record<string, unknown>;
  // toolUseId is only a join key to the PreToolUse row, and CC omits it from
  // some meta files (#5497). A missing key is fine; a present but wrongly typed
  // or empty one is still an unusable record.
  const hasToolUseId = toolUseId !== undefined && toolUseId !== null;
  if (hasToolUseId && !isNonEmptyString(toolUseId)) return null;
  if (typeof spawnDepth !== 'number' || !Number.isInteger(spawnDepth) || spawnDepth < 1) return null;
  const joinKey = hasToolUseId ? { toolUseId: toolUseId as string } : {};
  if (parentAgentId === undefined || parentAgentId === null) {
    return spawnDepth === 1 ? { ...joinKey, spawnDepth } : null;
  }
  if (!isNonEmptyString(parentAgentId)) return null;
  return { ...joinKey, parentAgentId, spawnDepth };
}

export function lineageRecorder(
  input: HookInput,
  ctx: HookContext = NOOP_CTX,
  deps: LineageDeps = nodeLineageDeps,
): HookResult {
  // Same switch as the start row: test harnesses must not write live telemetry.
  if (process.env.ORK_TELEMETRY_DISABLE === '1') return outputSilentSuccess();

  const { agent_id: agentId, session_id: sessionId, agent_transcript_path: transcript } = input;
  if (!isNonEmptyString(agentId) || !isNonEmptyString(sessionId) || !isNonEmptyString(transcript)) {
    return outputSilentSuccess();
  }

  const metaPath = metaPathFor(transcript, agentId);
  const lineage = metaPath ? parseLineage(deps.readText(metaPath)) : null;
  if (!lineage) {
    ctx.log(HOOK_NAME, `no usable meta record for agent ${agentId}, nothing written`, 'debug');
    return outputSilentSuccess();
  }

  // Claim only after a good read, so a failed first stop does not block a
  // later one. One row per agent_id, however often it stops.
  const log = spawnLogPath(getProjectDir());
  if (!deps.claim(log, sessionId, agentId) || deps.hasRow(log, sessionId, agentId)) {
    return outputSilentSuccess();
  }

  const row = {
    timestamp: new Date().toISOString(),
    source: 'lineage' as const,
    agent_id: agentId,
    session_id: sessionId,
    ...(lineage.toolUseId ? { tool_use_id: lineage.toolUseId } : {}),
    ...(lineage.parentAgentId ? { parent_agent_id: lineage.parentAgentId } : {}),
    spawn_depth: lineage.spawnDepth,
  };
  deps.append(log, `${JSON.stringify(row)}\n`);
  return outputSilentSuccess();
}
