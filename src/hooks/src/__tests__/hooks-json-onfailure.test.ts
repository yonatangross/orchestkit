import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Handler = { type: string; onFailure?: string; args?: string[] };
type Group = { matcher?: string; hooks: Handler[] };

const hooksJson = JSON.parse(readFileSync(join(__dirname, '../../hooks.json'), 'utf8')) as {
  hooks: Record<string, Group[]>;
};

function handlerFor(event: string, hook: string): Handler | undefined {
  return hooksJson.hooks[event]?.flatMap((g) => g.hooks).find((h) => h.args?.includes(hook));
}

describe('hooks.json security handlers warn on failure', () => {
  it.each([
    ['PreToolUse', 'pretool/guards'],
    ['PreSkillShellCommand', 'pretool/guards'],
    ['Elicitation', 'elicitation/elicitation-guard'],
  ])('%s handler %s leaves failure handling to the host', (event, hook) => {
    const h = handlerFor(event, hook);
    expect(h).toBeDefined();
    expect(h?.type).toBe('command');
    expect(h?.onFailure).toBeUndefined();
  });

  it('a missing Node executable cannot block the whole session', () => {
    for (const groups of Object.values(hooksJson.hooks)) {
      for (const handler of groups.flatMap(group => group.hooks)) {
        expect(handler.onFailure).not.toBe('block');
      }
    }
  });

  it('control: the output redaction handler is not a guard and does not set it', () => {
    expect(handlerFor('PostToolUse', 'posttool/mcp-output-transform')?.onFailure).toBeUndefined();
  });
});
