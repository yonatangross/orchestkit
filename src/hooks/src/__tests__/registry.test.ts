import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hooks as posttool } from '../entries/posttool.js';
import { hooks as pretool } from '../entries/pretool.js';

// The whole registry. Adding a hook means editing this list, so it cannot happen by accident.
const REGISTERED = [
  'PreToolUse Bash|Write|Edit pretool/guards',
  'Elicitation * elicitation/elicitation-guard',
  'PostToolUse mcp__* posttool/mcp-output-transform',
  'PostToolUse Read|Bash|Grep|Glob posttool/secret-handler',
];

type Registry = Record<string, Array<{ matcher?: string; hooks: Array<{ args: string[] }> }>>;

describe('hooks.json registry', () => {
  const registry = (JSON.parse(readFileSync(join(__dirname, '../../hooks.json'), 'utf8')) as { hooks: Registry }).hooks;
  const rows = Object.entries(registry).flatMap(([event, groups]) =>
    groups.flatMap((g) => g.hooks.map((h) => `${event} ${g.matcher ?? '*'} ${h.args[1]}`)),
  );

  it('registers exactly this set', () => {
    expect(rows).toEqual(REGISTERED);
  });

  it('every registered id resolves in an entry map, and no map holds more', () => {
    // The review gate is registered by the review-pr skill's own frontmatter, not hooks.json.
    const skill = readFileSync(join(__dirname, '../../../skills/review-pr/SKILL.md'), 'utf8');
    expect(skill).toContain('run-hook.mjs skill/review-post-gate');
    const mapped = Object.keys({ ...pretool, ...posttool }).sort();
    expect(mapped).toEqual([...rows.map((r) => r.split(' ')[2]), 'skill/review-post-gate'].sort());
  });
});
