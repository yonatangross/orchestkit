import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hooks as posttool } from '../entries/posttool.js';
import { commandGuardIds, hooks as pretool } from '../entries/pretool.js';
import { hooks as skillHooks } from '../entries/skill.js';
import { BUNDLES_OF, bundleCandidates } from '../../bin/bundle-map.mjs';

// Entry map per bundle name (bundles.json). The runner loads a hook from the first candidate
// bundle bin/bundle-map.mjs names, so a handler must live in that bundle's map.
const ENTRY_MAPS: Record<string, Record<string, unknown>> = { pretool, posttool, skill: skillHooks };

// The whole registry. Adding a hook means editing this list, so it cannot happen by accident.
const REGISTERED = [
  // The automatic session handoff (operator pick 2026-12-09): one standalone script, not a bundle handler.
  'SessionStart * inject',
  'SessionEnd * write',
  'PreCompact * write',
  'Stop * write',
  'PreToolUse Bash|Write|Edit pretool/guards',
  'PreSkillShellCommand Bash|PowerShell pretool/guards',
  'Elicitation * elicitation/elicitation-guard',
  'PostToolUse mcp__.* posttool/mcp-output-transform',
  'PostToolUse Read|Bash|Grep|Glob posttool/secret-handler',
];

type Registry = Record<string, Array<{ matcher?: string; hooks: Array<{ args: string[] }> }>>;

describe('hooks.json registry', () => {
  const registry = (JSON.parse(readFileSync(join(__dirname, '../../hooks.json'), 'utf8')) as { hooks: Registry }).hooks;
  const rows = Object.entries(registry).flatMap(([event, groups]) =>
    groups.flatMap((g) => g.hooks.map((h) => `${event} ${g.matcher ?? '*'} ${h.args[1]}`)),
  );
  // Entries that run bin/handoff.mjs directly are not bundle handlers, so they have no entry-map id.
  const handoffRows = Object.entries(registry).flatMap(([event, groups]) =>
    groups.flatMap((g) =>
      g.hooks.filter((h) => h.args[0].endsWith('/hooks/bin/handoff.mjs')).map((h) => `${event} ${g.matcher ?? '*'} ${h.args[1]}`),
    ),
  );

  it('registers exactly this set', () => {
    expect(rows).toEqual(REGISTERED);
    for (const [event, id] of Object.entries(commandGuardIds)) {
      expect(registry[event][0].hooks[0].args.slice(1)).toEqual(event === 'PreToolUse' ? [id] : [id, event]);
      expect(pretool[id]).toBeTypeOf('function');
    }
  });

  it('every registered id resolves in an entry map, and no map holds more', () => {
    // The review gate is registered by the review-pr skill's own frontmatter, not hooks.json.
    const skill = readFileSync(join(__dirname, '../../../skills/review-pr/SKILL.md'), 'utf8');
    expect(skill).toContain('run-hook.mjs skill/review-post-gate');
    const mapped = Object.keys({ ...pretool, ...posttool, ...skillHooks }).sort();
    const bundled = rows.filter((r) => !handoffRows.includes(r));
    expect(handoffRows).toHaveLength(4);
    expect(mapped).toEqual([...new Set(bundled.map((r) => r.split(' ')[2])), 'skill/review-post-gate'].sort());
  });

  it('every handler id is in the entry map of its first candidate bundle', () => {
    for (const [name, map] of Object.entries(ENTRY_MAPS)) {
      for (const id of Object.keys(map)) {
        expect(bundleCandidates(id)[0], `${id} is in ${name}`).toBe(name);
      }
    }
  });

  it('the bundle map names only bundles the build produces, and every built bundle has an entry map', () => {
    const built = Object.keys(JSON.parse(readFileSync(join(__dirname, '../../bundles.json'), 'utf8')) as Record<string, string>).sort();
    expect(Object.keys(ENTRY_MAPS).sort()).toEqual(built);
    for (const names of Object.values(BUNDLES_OF)) {
      for (const name of names) expect(built).toContain(name);
    }
  });
});
