#!/usr/bin/env node
// Structure test: the only reviewer type anywhere in /ork:review-pr is read-only (#4677).
//
// The skill-scoped post gate sees the main thread only; the Bash calls of a spawned agent
// are not seen (agent frontmatter hooks are ignored, #3461), and a spawned agent's Bash can
// reach a keychain login, a git credential helper, an SSH key or ~/.netrc whatever the
// environment holds. So every reviewer, refuter and checker the skill starts is the
// `ork:review-reader` agent type: Read, Grep and Glob, no shell, no web or MCP tool, no way
// to start or message another agent. The diff and the CI evidence reach it as files the
// gated main thread stages. There are no fallback modes: with no Workflow tool the run ends
// BLOCKED, and the gate refuses an Agent or Task call of any other type.
//
// What is read:
//   1. every `agentType: "..."` and `subagent_type="..."` literal in EVERY file under
//      src/skills/review-pr (workflows, SKILL.md, rules, references, json), each of which
//      must be `ork:review-reader`; and every `Agent(` or `Task(` call in prose or code,
//      which must name that type;
//   2. the review-reader definition: tools exactly Read, Grep, Glob, and a disallowedTools
//      list that names every tool a workflow agent could still reach;
//   3. phrases that claim more than holds (no route to a login, inherits none, ...) are
//      banned in the skill docs, the gate header and the resolver.
// Controls: each check has a planted bad input the same checker must flag, the literal count
// must be above a floor so a scan that matches nothing fails loudly, and a workflow with no
// agent type at all is a failure.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SKILL = path.join(ROOT, 'src/skills/review-pr');
const WORKFLOWS = path.join(SKILL, 'workflows');
const AGENTS = path.join(ROOT, 'src/agents');
const GATE = path.join(ROOT, 'src/hooks/src/skill/review-post-gate.ts');
const READER = 'ork:review-reader';
const ALLOWED = new Set(['Read', 'Grep', 'Glob']);
// every tool a workflow agent could still reach, named so the deny does not depend on the allowlist alone
const MUST_DENY = ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Agent', 'Task', 'SendMessage', 'Skill', 'WebFetch', 'WebSearch', 'ToolSearch', 'mcp__*'];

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

function frontmatter(markdown) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(markdown);
  return fm ? fm[1].split('\n') : null;
}

/** The tools an agent definition grants: the `tools:` list of its frontmatter, comments dropped. */
export function toolsOf(markdown) {
  const lines = frontmatter(markdown);
  if (!lines) return null;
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

/** The disallowedTools list of an agent definition (inline form), or null. */
export function deniedOf(markdown) {
  const lines = frontmatter(markdown);
  const line = lines && lines.find((l) => /^disallowedTools:/.test(l));
  if (!line) return null;
  return line.replace(/^disallowedTools:\s*/, '').trim().replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean);
}

/** Why an agent definition is not read-only, or null. */
export function notReadOnly(markdown) {
  const tools = toolsOf(markdown);
  if (tools === null) return 'no tools list (an agent with no list gets every tool)';
  if (tools.length === 0) return 'an empty tools list';
  const bad = tools.filter((t) => !ALLOWED.has(t));
  return bad.length ? `grants ${bad.join(', ')}` : null;
}

/** Why the deny list is short of MUST_DENY, or null. */
export function deniesTooLittle(markdown) {
  const denied = deniedOf(markdown);
  if (denied === null) return 'no disallowedTools list';
  const missing = MUST_DENY.filter((t) => !denied.includes(t));
  return missing.length ? `disallowedTools does not name ${missing.join(', ')}` : null;
}

/** Every agent type literal in a text, with its line, and every Agent( / Task( call that names no type. */
export function agentTypeProblems(text, where) {
  const problems = [];
  let literals = 0;
  for (const m of text.matchAll(/(?:agentType\s*[:=]\s*|subagent_type\s*[:=]\s*)(["'])([^"']*)\1/g)) {
    literals += 1;
    if (m[2] !== READER) problems.push(`${where}:${text.slice(0, m.index).split('\n').length} names agent type "${m[2]}"`);
  }
  for (const m of text.matchAll(/(^|[^\w.])(Agent|Task)\(/g)) {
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
    if (!call.includes(`"${READER}"`)) problems.push(`${where}:${text.slice(0, m.index).split('\n').length} ${m[2]}( call that does not name ${READER}`);
  }
  return { problems, literals };
}

/** Claims that say more than holds. Each is a phrase an earlier round of this work wrote and a review disproved. */
const OVERCLAIMS = [
  /\bno route to (?:a |an )?(?:keychain|login|git credential|ssh|netrc|\S*\.netrc)/i,
  /\bno route to\b[^.\n]{0,40}(?:keychain|credential|netrc|ssh)/i,
  /\binherits? none\b/i,
  /\bhas none to inherit\b/i,
  /\bnone for a (?:spawned )?reviewer to inherit\b/i,
  /\bspawned agents included\b/i,
  /\bfinds? no login\b/i,
  /\bso a gh credential helper[^.\n]*finds no login/i,
];
export function overclaims(text, where) {
  const out = [];
  for (const re of OVERCLAIMS) {
    const m = re.exec(text);
    if (m) out.push(`${where}:${text.slice(0, m.index).split('\n').length} overclaims: "${m[0]}"`);
  }
  return out;
}

// ---- controls: every checker must be able to fail
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - Bash\n---\n') !== null, 'control: an agent with Bash is flagged');
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - Agent(ork:test-generator)\n---\n') !== null, 'control: an agent that can spawn another is flagged');
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - WebFetch\n---\n') !== null, 'control: a web tool is flagged');
check(notReadOnly('---\nname: x\n---\n') !== null, 'control: no tools list is flagged');
check(notReadOnly('---\nname: x\ntools:\n  - Read\n  - Grep\n  # a comment\n  - Glob\n---\n') === null, 'control: Read, Grep and Glob pass');
check(deniesTooLittle('---\nname: x\ndisallowedTools: [Bash, Write]\n---\n') !== null, 'control: a short deny list is flagged');
check(deniesTooLittle('---\nname: x\n---\n') !== null, 'control: no deny list is flagged');
check(deniesTooLittle(`---\nname: x\ndisallowedTools: [${MUST_DENY.join(', ')}]\n---\n`) === null, 'control: the full deny list passes');
check(agentTypeProblems('Agent(subagent_type="ork:security-auditor", prompt="x")', 'plant').problems.length > 0, 'control: a security-auditor literal in a rule file is flagged');
check(agentTypeProblems('const r = { agentType: "ork:code-quality-reviewer" }', 'plant').problems.length > 0, 'control: an agentType literal in a script is flagged');
check(agentTypeProblems('Agent(name="x", prompt="y")', 'plant').problems.length > 0, 'control: an Agent( call with no type is flagged');
check(agentTypeProblems('Task(prompt="y")', 'plant').problems.length > 0, 'control: a Task( call with no type is flagged');
check(agentTypeProblems(`Agent(subagent_type="${READER}", prompt="y")`, 'plant').problems.length === 0, 'control: a review-reader call passes');
check(agentTypeProblems('TaskCreate(subject="x")', 'plant').problems.length === 0, 'control: TaskCreate( is not a spawn');
check(overclaims('A spawned reviewer inherits none.', 'plant').length > 0, 'control: "inherits none" is flagged');
check(overclaims('so they have no route to a keychain login', 'plant').length > 0, 'control: "no route to a keychain login" is flagged');
check(overclaims('so a gh credential helper a git child starts finds no login', 'plant').length > 0, 'control: the resolver promise is flagged');
check(overclaims('Reviewers can read files but cannot run anything or post.', 'plant').length === 0, 'control: an exact claim passes');

// ---- 1. every literal under the whole skill
const textFiles = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(md|js|mjs|json|sh|ts|yml|yaml)$/.test(name)) textFiles.push(p);
  }
})(SKILL);
check(textFiles.length >= 20, `the skill's files were found (${textFiles.length}, floor 20)`);
let literals = 0;
let calls = 0;
for (const f of textFiles) {
  const rel = path.relative(ROOT, f);
  const text = readFileSync(f, 'utf8');
  const { problems, literals: n } = agentTypeProblems(text, rel);
  literals += n;
  calls += (text.match(/(^|[^\w.])(Agent|Task)\(/g) || []).length;
  check(problems.length === 0, `${rel} names only ${READER}${problems.length ? `: ${problems.join('; ')}` : ''}`);
}
check(literals >= 8, `the agent type literals were found (${literals}, floor 8: the roles of review-fanout plus rule-check)`);
check(calls === 0, 'the skill never starts an Agent or Task directly, even a reader');
const instructions = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
check(/If the Workflow tool is unavailable or refused, end the run as .BLOCKED/.test(instructions),
  'unavailable or refused Workflow ends the review as BLOCKED');

// every agent() call in the workflows names a type, or it gets the default agent with every tool
const files = readdirSync(WORKFLOWS).filter((f) => f.endsWith('.js'));
check(files.length >= 2, `the review workflows were found (${files.join(', ')})`);
let sites = 0;
for (const f of files) {
  const text = readFileSync(path.join(WORKFLOWS, f), 'utf8');
  for (const m of text.matchAll(/(^|[^\w.])agent\(/g)) {
    const before = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index + 1);
    if (/^\s*\/\//.test(before)) continue;
    sites += 1;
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

// ---- 2. the reader definition
const readerFile = path.join(AGENTS, 'review-reader.md');
check(existsSync(readerFile), 'src/agents/review-reader.md exists');
if (existsSync(readerFile)) {
  const md = readFileSync(readerFile, 'utf8');
  const why = notReadOnly(md);
  check(why === null, `${READER} is read-only${why ? `: ${why}` : ''}`);
  const less = deniesTooLittle(md);
  check(less === null, `${READER} denies every other tool by name${less ? `: ${less}` : ''}`);
  check(!/changed-file list and the CI status as files/.test(md), `${READER} does not promise a file the caller never stages`);
}

// ---- 3. claims
for (const f of [...textFiles.filter((p) => p.endsWith('.md')), readerFile, GATE, path.join(SKILL, 'scripts/resolve-target.sh'), path.join(SKILL, 'scripts/review-clean.sh')]) {
  if (!existsSync(f)) continue;
  const found = overclaims(readFileSync(f, 'utf8'), path.relative(ROOT, f));
  check(found.length === 0, `${path.relative(ROOT, f)} makes no overclaim${found.length ? `: ${found.join('; ')}` : ''}`);
}

console.log(`\nreview-pr reviewers read-only: ${passed} passed, ${failed} failed (${literals} type literals, ${calls} Agent/Task calls scanned)`);
process.exit(failed ? 1 : 0);
