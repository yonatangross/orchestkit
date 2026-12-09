#!/usr/bin/env node
// Structure test: the reviewers /ork:review-pr spawns have no shell (#4677).
//
// The skill-scoped post gate sees the main thread only; the Bash calls of a spawned
// agent are not seen (agent frontmatter hooks are ignored, #3461), and a spawned
// agent's Bash can reach a keychain login, a git credential helper, an SSH key or
// ~/.netrc whatever the environment holds. So the reviewers the workflows start run as
// read-only agent types: Read, Grep and Glob, no Bash, no Agent, no SendMessage, no
// Skill, no web or MCP tool. The diff and context reach them as files the gated main
// thread stages; a command result they need is run in the main thread and passed in.
//
// What is read: every `agentType: "ork:<name>"` literal in the review workflows, each
// resolved to src/agents/<name>.md and its `tools:` list. Controls: a bad agent
// (Bash, Agent(...), a web tool) must be flagged by the same checker, the literal
// count must be above a floor so an enumeration that matches nothing fails loudly, and
// a workflow with no agent type at all is a failure, not a pass.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKFLOWS = path.join(ROOT, 'src/skills/review-pr/workflows');
const AGENTS = path.join(ROOT, 'src/agents');
const ALLOWED = new Set(['Read', 'Grep', 'Glob']);

let failed = 0;
let passed = 0;
const check = (cond, msg) => {
  if (cond) {
    passed += 1;
    console.log(`  PASS ${msg}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${msg}`);
  }
};

/** The tools an agent definition grants: the `tools:` list of its frontmatter, comments dropped. */
export function toolsOf(markdown) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(markdown);
  if (!fm) return null;
  const lines = fm[1].split('\n');
  const at = lines.findIndex((l) => /^tools:/.test(l));
  if (at < 0) return null;
  const inline = lines[at].replace(/^tools:\s*/, '').trim();
  if (inline) return inline.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean);
  const tools = [];
  for (const l of lines.slice(at + 1)) {
    if (/^\s*#/.test(l)) continue;
    const m = /^\s+-\s+(\S+)/.exec(l);
    if (!m) break;
    tools.push(m[1]);
  }
  return tools;
}

/** Why an agent definition is not read-only, or null. */
export function notReadOnly(markdown) {
  const tools = toolsOf(markdown);
  if (tools === null) return 'no tools list (an agent with no list gets every tool)';
  if (tools.length === 0) return 'an empty tools list';
  const bad = tools.filter((t) => !ALLOWED.has(t));
  return bad.length ? `grants ${bad.join(', ')}` : null;
}

// controls: the checker itself must be able to fail
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - Bash\n---\n') !== null, 'control: an agent with Bash is flagged');
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - Agent(ork:test-generator)\n---\n') !== null, 'control: an agent that can spawn another is flagged');
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - WebFetch\n---\n') !== null, 'control: a web tool is flagged');
check(notReadOnly('---\nname: x\n---\n') !== null, 'control: no tools list is flagged');
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - Grep\n  # a comment\n  - Glob\n---\n') === null, 'control: Read, Grep and Glob pass');

const files = readdirSync(WORKFLOWS).filter((f) => f.endsWith('.js'));
const types = new Map();
for (const f of files) {
  const text = readFileSync(path.join(WORKFLOWS, f), 'utf8');
  for (const m of text.matchAll(/agentType:\s*"([^"]+)"/g)) {
    if (!types.has(m[1])) types.set(m[1], []);
    types.get(m[1]).push(f);
  }
}
check(files.length >= 2, `the review workflows were found (${files.join(', ')})`);
check(types.size >= 1, `the workflows name at least one agent type (found ${types.size})`);

// Every agent() call names an agent type: a call with none gets the default agent, which has every tool.
let sites = 0;
for (const f of files) {
  const text = readFileSync(path.join(WORKFLOWS, f), 'utf8');
  for (const m of text.matchAll(/(^|[^\w.])agent\(/g)) {
    const before = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index + 1);
    if (/^\s*\/\//.test(before)) continue;
    sites += 1;
    // the call ends at its matching paren
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (let i = end; i < text.length; i += 1) {
      if (text[i] === '(') depth += 1;
      if (text[i] === ')' && --depth === 0) {
        end = i;
        break;
      }
    }
    const call = text.slice(m.index, end + 1);
    const line = text.slice(0, m.index).split('\n').length;
    check(/agentType:/.test(call), `${f}:${line} agent() names an agent type`);
  }
}
check(sites >= 4, `the agent() call sites were found (${sites}, floor 4)`);

for (const [type, where] of types) {
  const name = type.replace(/^ork:/, '');
  const file = path.join(AGENTS, `${name}.md`);
  if (!type.startsWith('ork:') || !existsSync(file)) {
    check(false, `${type} (${[...new Set(where)].join(', ')}) resolves to src/agents/${name}.md`);
    continue;
  }
  const why = notReadOnly(readFileSync(file, 'utf8'));
  check(why === null, `${type} is read-only${why ? `: ${why}` : ''} (used in ${[...new Set(where)].join(', ')})`);
}

console.log(`\nreview-pr reviewers read-only: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
