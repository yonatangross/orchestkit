import { outputSilentSuccess } from '../lib/common.js';
import { endReview, marker, startReview } from '../lib/review-session.js';
import type { HookInput, HookResult } from '../types.js';

export { reviewing, reviewRoot } from '../lib/review-session.js';

// Both channels: the alpha marketplace entry installs the same skill as ork-alpha.
const LAUNCH = /^(?:ork(?:-alpha)?:)?review-pr$/;
const TYPED = /^\/(?:ork(?:-alpha)?:)?review-pr(?:\s|$)/;
const DONE = /^\/(?:ork(?:-alpha)?:)?review-pr\s+--done$/;

export function reviewSession(input: HookInput): HookResult {
  const path = marker(input);
  if (path) {
    const prompt = (input.hook_event === 'UserPromptSubmit' && input.prompt?.trim()) || '';
    const launch = input.hook_event === 'PreToolUse' && input.tool_name === 'Skill' && LAUNCH.test(String(input.tool_input?.skill));
    if (DONE.test(prompt)) {
      endReview(path);
    } else if (launch || TYPED.test(prompt)) {
      startReview(path);
    }
  }
  return outputSilentSuccess();
}
