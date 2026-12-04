#!/usr/bin/env node
// Assertion (a) of tests/agents/test-mcp-declared-vs-granted.sh, reworked for #3132/#3461.
// Claude Code ignores the `mcpServers:` frontmatter field for plugin agents, so the
// old check (declared server must be granted) had nothing left to compare. It now
// asserts on the grant alone, for one agent file:
//   1. no `mcpServers:` key (it would read as a grant it is not)
//   2. a context7 grant is a pair: resolve-library-id AND query-docs (or the
//      mcp__context7__* wildcard). query-docs without a library ID, or the reverse,
//      is a half grant that cannot answer a docs question.
// Usage: node check-agent-grants.mjs <agent.md>
// Prints one "FAIL [agent]: reason" line per violation, nothing when clean.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const file = process.argv[2];
const name = basename(file, '.md');
const content = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
if (!fmMatch) process.exit(0);
const fm = fmMatch[1];

const out = [];
const flag = (m) => { out[out.length] = `FAIL [${name}]: ${m}`; };

if (/^mcpServers:/m.test(fm)) {
  flag('has an mcpServers: key; Claude Code ignores it for plugin agents, grant through tools: only');
}

const toolsBlock = fm.match(/^tools:\s*\n((?:[ \t]*(?:-[ \t]+\S[^\n]*|#[^\n]*)\n?)+)/m);
const tools = toolsBlock
  ? toolsBlock[1].split('\n').map((l) => l.replace(/^[ \t]*-[ \t]+/, '').trim()).filter((l) => l && !l.startsWith('#'))
  : [];
const ctx = tools.filter((t) => t.startsWith('mcp__context7__'));
if (ctx.length > 0 && !ctx.includes('mcp__context7__*')) {
  for (const need of ['mcp__context7__resolve-library-id', 'mcp__context7__query-docs']) {
    if (!ctx.includes(need)) flag(`context7 half grant: missing ${need}`);
  }
}
for (const l of out) console.log(l);
