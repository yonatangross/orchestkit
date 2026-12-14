/**
 * The review gate and posting consent answer different questions about the
 * parent chain of the current assistant tool call. The newest review event
 * controls the gate. Only the current user turn can authorize a post.
 *
 * "Typed" means submitted as a prompt. Claude Code's command row does not
 * always distinguish a person from an SDK client submitting the same prompt.
 * A Skill tool call can arm the gate but cannot release it or grant consent.
 * It arms the calls after it, never itself: a launch after a release passes.
 * An in-place edit of a real command row preserves its UUID and position.
 * Such an edit could release the gate or grant posting consent. This reader
 * relies on transcript integrity, in addition to the write guard (#4677).
 *
 * Missing evidence, including a link outside the last 32 MiB, grants nothing.
 */

import type { HookInput } from '../types.js';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const MAX_BYTES = 32 * 1024 * 1024;

function readTail(path: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(size, MAX_BYTES);
    const buf = Buffer.alloc(len);
    if (readSync(fd, buf, 0, len, size - len) !== len) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: { skill?: unknown };
  text?: unknown;
  content?: unknown;
}

interface Entry {
  type?: string;
  subtype?: string;
  isMeta?: boolean;
  isSynthetic?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  sessionId?: string;
  agentId?: string;
  sourceToolUseID?: string;
  source_tool_use_id?: string;
  pastedContents?: unknown;
  uuid?: string;
  parentUuid?: string | null;
  logicalParentUuid?: string;
  message?: { role?: string; content?: unknown };
}

function blocks(content: unknown): Block[] {
  return Array.isArray(content) ? content.filter((b) => b && typeof b === 'object') : [];
}

function isChild(input: HookInput): boolean {
  return Boolean(input.agent_id || input.parent_agent_id || input.agent_transcript_path) ||
    /(?:^|[\\/])(?:subagents[\\/]|agent-[^\\/]+\.jsonl$)/i.test(input.transcript_path ?? '');
}

// The newest row that names the call must be complete, not a partial write.
function hasCallRow(text: string, toolId: string): boolean {
  const at = text.lastIndexOf(`"id":${JSON.stringify(toolId)}`);
  if (at < 0) return false;
  const end = text.indexOf('\n', at);
  try {
    JSON.parse(text.slice(text.lastIndexOf('\n', at) + 1, end < 0 ? undefined : end));
    return true;
  } catch {
    return false;
  }
}

const ROW_WAIT_MS = 1500;
const ROW_POLL_MS = 50;
/**
 * Claude Code can start this hook before it writes the row of the current call
 * (seen live on 2.1.347, about 0.1 s late). Call this once, before the walks.
 * It decides nothing: without the row the walks find nothing and grant nothing.
 */
export function waitForCallRow(input: HookInput): void {
  const { transcript_path: path, tool_use_id: toolId } = input;
  if (!path || !toolId || isChild(input)) return;
  const deadline = Date.now() + ROW_WAIT_MS;
  for (;;) {
    const text = readTail(path);
    if (text === null || hasCallRow(text, toolId) || Date.now() >= deadline) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ROW_POLL_MS);
  }
}

// Index the bounded tail once per walk. File order rules out forward links
// and cycles, including a forged parent appended after the current call.
function* callChain(path: string | undefined, toolId: string | undefined, purpose: 'gate' | 'post'): Generator<Entry> {
  if (!path || !toolId) return;
  const text = readTail(path);
  if (text === null) return;
  const rows = new Map<string, { row: Entry; index: number }>();
  let start: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: Entry;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // The window can begin in the middle of a row.
    }
    if (!row || typeof row.uuid !== 'string' || !row.uuid) continue;
    if (rows.has(row.uuid)) return;
    rows.set(row.uuid, { row, index: rows.size });
    if (row.type !== 'assistant') continue;
    for (const block of blocks(row.message?.content)) {
      if (block.type !== 'tool_use' || block.id !== toolId) continue;
      if (start) return;
      start = row.uuid;
    }
  }
  if (!start) return;
  let current = rows.get(start);
  const session = current?.row.sessionId;
  while (current) {
    const { row, index } = current;
    if (row.isSidechain || row.agentId || (session && row.sessionId && row.sessionId !== session)) return;
    let parent = row.parentUuid;
    if (row.subtype === 'compact_boundary') {
      if (purpose === 'post' || row.type !== 'system' || parent !== null) return;
      parent = row.logicalParentUuid;
    }
    yield row;
    if (typeof parent !== 'string') return;
    current = rows.get(parent);
    if (!current || current.index >= index) return;
  }
}

const TYPED = /^(?:<command-message>[^<]*<\/command-message>\n)?<command-name>\/ork:review-pr<\/command-name>(?:\n?<command-args>([\s\S]*)<\/command-args>)?\s*$/;

function typedArgs(row: Entry): string[] | null {
  const message = row.message;
  if (row.type !== 'user' || row.isMeta || row.isSynthetic || row.isCompactSummary ||
      row.sourceToolUseID || row.source_tool_use_id || message?.role !== 'user' || typeof message.content !== 'string') return null;
  if (row.pastedContents && Object.keys(row.pastedContents).length) return null;
  const match = message.content.match(TYPED);
  return match ? (match[1] ?? '').split(/\s+/).filter(Boolean) : null;
}

/** No earlier prompt, compaction summary or previous release can authorize posting. */
export function chainUserCommandArgs(path: string | undefined, toolId: string | undefined): string[] | null {
  for (const row of callChain(path, toolId, 'post')) {
    if (row.isCompactSummary) return null;
    if (row.type !== 'user' || row.isMeta) continue;
    const content = row.message?.content;
    if (Array.isArray(content) && content.length && content.every(b => b?.type === 'tool_result')) continue;
    return typedArgs(row);
  }
  return null;
}

const REVIEW_COMMAND = /<command-name>\s*\/?(?:ork:)?review-pr\s*<\/command-name>|^\s*\/(?:ork:)?review-pr(?:\s|$)/;
const REVIEW_BODY = /^Base directory for this skill:[^\r\n]*[\\/]review-pr[\\/]?\s*$/m;
function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  return blocks(content).filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
}

// The last part of the name decides, so a launch under any prefix arms.
const REVIEW_SKILL = /(?:^|:)review-pr$/;
function startsReview(block: Block): boolean {
  const skill = block.input?.skill;
  return block.type === 'tool_use' && block.name === 'Skill' && typeof skill === 'string' && REVIEW_SKILL.test(skill);
}

/** First event wins. A loaded body may be the expansion of a typed release.
 * Defer that one decision only while passing intervening meta rows. */
export function reviewGateEvent(input: HookInput): 'arm' | 'release' | 'none' {
  const path = input.transcript_path;
  if (!path || isChild(input)) return 'none';

  let pendingBody = false;
  for (const row of callChain(path, input.tool_use_id, 'gate')) {
    if (pendingBody && (row.isCompactSummary || row.subtype === 'compact_boundary')) return 'arm';
    if (row.isCompactSummary) continue;
    const content = row.message?.content;
    if (row.type === 'assistant' && blocks(content).some(b => startsReview(b) && b.id !== input.tool_use_id)) return 'arm';

    if (row.type === 'user') {
      const args = typedArgs(row);
      if (args?.length === 1 && args[0] === '--done') return 'release';
      const text = blockText(content);
      if (args || REVIEW_COMMAND.test(text)) return 'arm';
      if (blocks(content).some(b => b.type === 'tool_result' && REVIEW_BODY.test(blockText(b.content)))) return 'arm';
      if (REVIEW_BODY.test(text) || (row.isMeta && /^# Review PR\s*$/m.test(text))) {
        if (pendingBody || row.sourceToolUseID || row.source_tool_use_id) return 'arm';
        pendingBody = true;
        continue;
      }
    }
    if (pendingBody && !row.isMeta) return 'arm';
  }
  return pendingBody ? 'arm' : 'none';
}
