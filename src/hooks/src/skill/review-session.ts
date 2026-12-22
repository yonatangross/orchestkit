import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { outputSilentSuccess } from '../lib/common.js';
import type { HookInput, HookResult } from '../types.js';

// Both channels: the alpha marketplace entry installs the same skill as ork-alpha.
const LAUNCH = /^(?:ork(?:-alpha)?:)?review-pr$/;
const TYPED = /^\/(?:ork(?:-alpha)?:)?review-pr(?:\s|$)/;
const DONE = /^\/(?:ork(?:-alpha)?:)?review-pr\s+--done$/;

// Scope follows the host session, including compaction. Use an opaque name
// next to its transcript. Never read a marker or follow a link to write one.
function marker(input: HookInput): string | undefined {
  if (!input.session_id || !input.transcript_path || !isAbsolute(input.transcript_path) || input.agent_id || input.parent_agent_id) return;
  const key = createHash('sha256').update(input.session_id).digest('hex');
  return join(dirname(input.transcript_path), '.ork-review-' + key);
}

export function reviewSession(input: HookInput): HookResult {
  const path = marker(input);
  if (path) {
    const prompt = (input.hook_event === 'UserPromptSubmit' && input.prompt?.trim()) || '';
    const launch = input.hook_event === 'PreToolUse' && input.tool_name === 'Skill' && LAUNCH.test(String(input.tool_input?.skill));
    if (DONE.test(prompt)) {
      if (existsSync(path)) unlinkSync(path);
    } else if (launch || TYPED.test(prompt)) {
      try {
        writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }
  return outputSilentSuccess();
}

export function reviewing(input: HookInput): boolean {
  const path = marker(input);
  return Boolean(path && existsSync(path));
}

// Trust only the same release alongside this package. An arbitrary root
// from cwd, transcript text or a project environment is never a candidate.
// Recheck the bytes of the scripts before granting the original path pin.
export function reviewRoot(guards: string, command = ''): string {
  const script = command.trim().split(/\s+/, 2)[1];
  const sibling = (name: string) => basename(guards) === 'ork-guards'
    ? join(guards, '..', name)
    : join(guards, '..', '..', name, basename(guards));
  const stable = sibling('ork');
  const alpha = sibling('ork-alpha');
  const root = script?.startsWith(alpha + '/') || !existsSync(stable) ? alpha : stable;
  try {
    const { version } = JSON.parse(readFileSync(join(guards, '.claude-plugin/plugin.json'), 'utf8'));
    const manifest = JSON.parse(readFileSync(join(root, '.claude-plugin/plugin.json'), 'utf8'));
    if (manifest.name !== 'ork' || manifest.version !== version || realpathSync(root) !== root) return '';
    // The build pins every file of the folder: the scripts import each other.
    // A script the build did not pin was added later, so nothing is trusted.
    const pins = JSON.parse(readFileSync(join(guards, 'hooks/review-scripts.json'), 'utf8'));
    const scripts = join(root, 'skills/review-pr/scripts');
    const added = readdirSync(scripts).filter(name => /\.(?:mjs|cjs|js|sh|py)$/.test(name) && !Object.hasOwn(pins, name));
    if (added.length || !Object.keys(pins).length) return '';
    for (const name of Object.keys(pins)) {
      const path = join(scripts, name);
      if (realpathSync(path) !== path || createHash('sha256').update(readFileSync(path)).digest('hex') !== pins[name]) return '';
    }
    return root;
  } catch {
    return '';
  }
}
