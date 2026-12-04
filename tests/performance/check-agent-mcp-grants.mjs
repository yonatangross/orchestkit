#!/usr/bin/env node
// Per-agent MCP grant checks for tests/performance/test-mcp-overhead.sh.
// Usage: node check-agent-mcp-grants.mjs <agent.md> <mcp-servers.manifest.json>
// Prints one "FAIL [agent]: reason" line per violation and exits 0 either way;
// the caller treats any output as a failure. The servers an agent can reach
// are derived from `mcp__<server>__*` entries in its `tools:` list, because
// Claude Code ignores the `mcpServers:` frontmatter field for plugin agents.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const [file, manifestPath] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const listed = new Set([...Object.keys(manifest.configured || {}), ...Object.keys(manifest.unconfigured || {})]);
const name = basename(file, '.md');
const content = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
if (!fmMatch) {
  console.log(`FAIL [${name}]: no YAML frontmatter`);
  process.exit(0);
}
const fm = fmMatch[1];
const model = (fm.match(/^model:\s*(.+)$/m) || [, ''])[1].trim();

const bad = [];
const flag = (m) => { bad[bad.length] = m; };

const toolsBlock = fm.match(/^tools:\s*\n((?:[ \t]*(?:-[ \t]+\S[^\n]*|#[^\n]*)\n?)+)/m);
const inlineTools = fm.match(/^tools:\s*\[([^\]]*)\]/m);
let tools = [];
if (toolsBlock) {
  tools = toolsBlock[1].split('\n').map((l) => l.replace(/^[ \t]*-[ \t]+/, '').trim()).filter((l) => l && !l.startsWith('#'));
} else if (inlineTools) {
  tools = inlineTools[1].split(',').map((s) => s.trim()).filter(Boolean);
} else {
  flag('no tools: list (the tools list is the only MCP grant)');
}

// server = the segment between the first two double underscores; the hq-ext
// copy of stitch is the same server as stitch.
const servers = [...new Set(
  tools.filter((t) => t.startsWith('mcp__')).map((t) => t.split('__')[1]).map((s) => (s === 'plugin_hq-ext_stitch' ? 'stitch' : s)),
)];

if (model.startsWith('haiku') && servers.length > 5) {
  flag(`Haiku agent grants ${servers.length} MCP servers (max 5): ${servers.join(',')}`);
}
const allowedNlm = ['release-engineer', 'demo-producer'];
for (const s of servers) {
  if (s.includes('notebooklm')) {
    if (!allowedNlm.includes(name)) flag(`${s} granted (allowed only for: ${allowedNlm.join(' ')})`);
  } else if (!listed.has(s)) {
    flag(`grants server ${s} that tests/agents/mcp-servers.manifest.json does not list`);
  }
}
if (/^mcpServers:/m.test(fm)) {
  flag('has an mcpServers: key; Claude Code ignores it for plugin agents, grant through tools: only');
}
for (const b of bad) console.log(`FAIL [${name}]: ${b}`);
