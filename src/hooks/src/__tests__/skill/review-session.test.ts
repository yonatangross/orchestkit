import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { reviewRoot, reviewSession, reviewing } from '../../skill/review-session.js';
import type { HookInput } from '../../types.js';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-session-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('uses the host session across compaction and releases only on a typed command', () => {
  const input: HookInput = {
    tool_name: '', tool_input: {}, hook_event: 'UserPromptSubmit',
    session_id: 'first', transcript_path: join(dir, 'first.jsonl'),
  };
  reviewSession({ ...input, prompt: 'show /ork:review-pr 12' });
  expect(reviewing(input)).toBe(false);
  reviewSession({ ...input, prompt: '/ork:review-pr 12' });
  const compacted = { ...input, transcript_path: join(dir, 'after.jsonl') };
  expect(reviewing(compacted)).toBe(true);
  expect(reviewing({ ...input, session_id: 'second' })).toBe(false);
  reviewSession({ ...input, prompt: '/ork:review-pr --done', agent_id: 'reader' });
  expect(reviewing(input)).toBe(true);
  reviewSession({ ...compacted, prompt: '/ork:review-pr --done' });
  expect(reviewing(input)).toBe(false);
});

it.each(['review-pr', 'ork:review-pr', 'ork-alpha:review-pr'])('tracks both ways to launch %s until typed completion', skill => {
  const input: HookInput = { tool_name: '', tool_input: {}, hook_event: 'UserPromptSubmit',
    session_id: 'test', transcript_path: join(dir, 'test.jsonl') };
  for (const launch of [{ prompt: '/' + skill + ' 12' }, { hook_event: 'PreToolUse', tool_name: 'Skill', tool_input: { skill } }]) {
    reviewSession({ ...input, ...launch } as HookInput);
    expect(reviewing(input)).toBe(true);
    reviewSession({ ...input, prompt: '/' + skill + ' --done now' });
    expect(reviewing(input)).toBe(true);
    reviewSession({ ...input, prompt: ' /' + skill + '   --done ' });
    expect(reviewing(input)).toBe(false);
  }
});

it.each(['other:review-pr', 'ork:review-pr-notes', 'ork:implement'])('does not start a review for %s', skill => {
  const input: HookInput = { tool_name: 'Skill', tool_input: { skill }, hook_event: 'PreToolUse',
    session_id: 'test', transcript_path: join(dir, 'test.jsonl') };
  reviewSession(input);
  reviewSession({ ...input, hook_event: 'UserPromptSubmit', prompt: '/' + skill } as HookInput);
  expect(reviewing(input)).toBe(false);
});

it.each(['checkout', 'cache', 'alpha'])('pins the matching %s release and rejects changed or linked helpers', layout => {
  const leaf = layout === 'checkout' ? '' : '1.2.3';
  const guards = join(dir, 'ork-guards', leaf);
  const root = join(dir, layout === 'alpha' ? 'ork-alpha' : 'ork', leaf);
  const scripts = join(root, 'skills/review-pr/scripts');
  const file = join(scripts, 'post-review.mjs');
  for (const [path, name] of [[guards, 'ork-guards'], [root, 'ork']]) {
    mkdirSync(join(path, '.claude-plugin'), { recursive: true });
    writeFileSync(join(path, '.claude-plugin/plugin.json'), JSON.stringify({ name, version: '1.2.3' }));
  }
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(guards, 'hooks'));
  const pins: Record<string, string> = {};
  for (const name of ['post-review.mjs', 'gh-read.mjs', 'git-read.mjs', 'stage-input.mjs', 'resolve-target.sh']) {
    writeFileSync(join(scripts, name), name);
    pins[name] = createHash('sha256').update(name).digest('hex');
  }
  writeFileSync(join(guards, 'hooks/review-scripts.json'), JSON.stringify(pins));
  expect(reviewRoot(guards)).toBe(root);
  // Any file of the folder counts: the scripts import each other.
  for (const name of Object.keys(pins)) {
    writeFileSync(join(scripts, name), 'changed');
    expect(reviewRoot(guards), name).toBe('');
    writeFileSync(join(scripts, name), name);
  }
  expect(reviewRoot(guards)).toBe(root);
  // So does a script that was added after the build.
  writeFileSync(join(scripts, 'verdict_writeback.py'), '');
  expect(reviewRoot(guards)).toBe('');
  rmSync(join(scripts, 'verdict_writeback.py'));
  writeFileSync(join(guards, 'hooks/review-scripts.json'), '{}');
  expect(reviewRoot(guards)).toBe('');
  writeFileSync(join(guards, 'hooks/review-scripts.json'), JSON.stringify(pins));
  rmSync(file);
  writeFileSync(join(dir, 'other'), 'post-review.mjs');
  symlinkSync(join(dir, 'other'), file);
  expect(reviewRoot(guards)).toBe('');
});
