import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A security hook that times out or cannot start must block, not let the call run.
// Claude Code 2.1.295 added `onFailure: "block"` for command and http hooks (changelog);
// the support floor is above that. Without the key a timed-out PreToolUse hook is allowed.

type Handler = { type: string; onFailure?: string; args?: string[] };
type Group = { matcher?: string; hooks: Handler[] };

const hooksJson = JSON.parse(readFileSync(join(__dirname, '../../hooks.json'), 'utf8')) as {
  hooks: Record<string, Group[]>;
};

function handlerFor(event: string, hook: string): Handler | undefined {
  return hooksJson.hooks[event]?.flatMap((g) => g.hooks).find((h) => h.args?.includes(hook));
}

describe('hooks.json security handlers block on failure', () => {
  it.each([
    ['PreToolUse', 'pretool/guards'],
    ['PreSkillShellCommand', 'pretool/guards'],
    ['Elicitation', 'elicitation/elicitation-guard'],
  ])('%s handler %s sets onFailure block', (event, hook) => {
    const h = handlerFor(event, hook);
    expect(h).toBeDefined();
    expect(h?.type).toBe('command');
    expect(h?.onFailure).toBe('block');
  });

  it('the single review-pr handler blocks on failure', () => {
    const skill = readFileSync(join(__dirname, '../../../skills/review-pr/SKILL.md'), 'utf8');
    const front = skill.split('\n---\n')[0] ?? '';
    const handlers = front.split('\n').filter((l) => l.includes('skill/review-post-gate'));
    expect(handlers).toHaveLength(1);
    expect(front.split('\n').filter((l) => l.trim() === 'onFailure: block')).toHaveLength(1);
  });

  it('control: the output redaction handler is not a guard and does not set it', () => {
    expect(handlerFor('PostToolUse', 'posttool/mcp-output-transform')?.onFailure).toBeUndefined();
  });
});
