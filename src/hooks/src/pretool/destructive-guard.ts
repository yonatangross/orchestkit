/**
 * Destructive command guard: stops what has no undo.
 *
 * Deny: recursive rm outside the worktree and temp directories, terraform or
 * tofu destroy, 1Password deletes, removing a production env file.
 * Ask: editing a production env file.
 * Anything it cannot read is allowed.
 */

import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputAsk, outputDeny, outputSilentSuccess } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import { deleteRoots, isDisposableOrInside, resolveTarget } from '../lib/delete-scope.js';
import { LITERAL_DOLLAR, programOf, readCommand, readsScriptFromStdin, shellProgram, type Segment } from '../lib/shell-words.js';

const PROD_ENV = /(?:^|\/)(?:\.env(?:\.[\w-]+)*\.(?:prod|production)(?:\.local)?|(?:prod|production)\.env)$/i;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash']);
/** A `$` that was single quoted stands in as a NUL; a shell that reads the text expands it. */
const plain = (text: string): string => text.replaceAll(LITERAL_DOLLAR, '$');

type Verdict = { decision: 'deny' | 'ask'; reason: string } | null;

const deny = (what: string): Verdict => ({
  decision: 'deny',
  reason: `${what}. It has no undo. If you mean it, run it yourself in a terminal.`,
});
const askEdit = (path: string): Verdict => ({ decision: 'ask', reason: `This changes a production env file: ${path}` });

interface Scope {
  cwd: string | null;
  roots: string[];
}

function judgeSegment(seg: Segment, scope: Scope, depth: number): Verdict {
  const { program, args } = programOf(seg.words);
  const operands = args.filter((a) => !a.startsWith('-'));

  if (program === 'cd') {
    scope.cwd = operands.length === 1 ? resolveTarget(operands[0], scope.cwd) : null;
    return null;
  }
  if (program === 'rm' || program === 'unlink') {
    const prod = operands.find((a) => PROD_ENV.test(a));
    if (prod) return deny(`Removing a production env file: ${prod}`);
    if (!args.some((a) => a === '--recursive' || /^-[a-zA-Z]*[rR]/.test(a))) return null;
    for (const word of operands) {
      const target = resolveTarget(word, scope.cwd);
      if (target !== null && !isDisposableOrInside(target, scope.roots)) {
        return deny(`Recursive delete outside the worktree: ${target}`);
      }
    }
    return null;
  }
  if (program === 'terraform' || program === 'tofu' || program === 'terragrunt') {
    const destroys = operands.includes('destroy') || (operands.includes('apply') && args.includes('-destroy'));
    return destroys ? deny(`${program} destroy`) : null;
  }
  if (program === 'op') {
    const at = operands.indexOf('delete');
    return at > 0 && ['item', 'document', 'vault'].includes(operands[at - 1]) ? deny(`op ${operands[at - 1]} delete`) : null;
  }
  if (program === 'vercel' && operands[0] === 'env' && ['add', 'rm', 'remove', 'update'].includes(operands[1] ?? '')) {
    return operands.includes('production') ? { decision: 'ask', reason: 'This changes a Vercel production variable.' } : null;
  }
  if (program === 'eval' && depth < 2) {
    return args.length > 0 ? judgeCommand(args.join(' '), { ...scope }, depth + 1) : null;
  }
  if (SHELLS.has(program) && depth < 2) {
    // A shell checks its own redirects too: `dash x > .env.production`. A nested deny still comes first.
    const script = shellProgram(args).command;
    const nested = script !== null ? judgeCommand(script, { ...scope }, depth + 1) : null;
    if (nested?.decision === 'deny') return nested;
    const written = seg.writes.find((a) => PROD_ENV.test(a));
    return written ? askEdit(written) : nested;
  }

  const written = [...seg.writes];
  if (program === 'tee' || program === 'truncate') written.push(...operands);
  if (program === 'sed' && args.some((a) => a.startsWith('-i') || a === '--in-place')) written.push(...operands);
  if (program === 'cp') written.push(...operands.slice(-1));
  if (program === 'mv') written.push(...operands);
  const prod = written.find((a) => PROD_ENV.test(a));
  return prod ? askEdit(prod) : null;
}

// The one thing worth refusing even when the line cannot be read: a recursive
// remove aimed straight at the root or the home directory.
const CATASTROPHIC_RM = /\brm\s+(?:-[a-zA-Z]*\s+|--recursive\s+|--force\s+)*(?:--\s+)?(?:\/|~|\$HOME|\$\{HOME\})\/?\*?(?=\s|$|;|&|\|)/;

function judgeCommand(command: string, scope: Scope, depth = 0): Verdict {
  const segments = readCommand(command);
  if (segments === null) {
    const recursive = /\brm\s+(?:\S+\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=\s)/.test(command);
    return recursive && CATASTROPHIC_RM.test(command) ? deny('Recursive delete of the root or home directory') : null;
  }
  let asked: Verdict = null;
  // A cd inside a subshell is kept for the segments after it, so `(cd / && rm -rf etc)` is read.
  for (const seg of segments) {
    const verdict = judgeSegment(seg, scope, depth);
    if (verdict?.decision === 'deny') return verdict;
    asked ??= verdict;
    // A shell fed text on stdin runs it: `bash <<EOF ... EOF` or `bash <<< "..."`. The body is the one
    // the reader parsed, so a near-miss terminator (`  EOF`) that keeps the rest of the line in the
    // body is judged here and does not stop the guard reading (it is not its own heredoc pattern).
    const shell = programOf(seg.words);
    if (depth < 2 && SHELLS.has(shell.program) && readsScriptFromStdin(shell.args)) {
      for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(plain)]) {
        const inner = judgeCommand(text, { ...scope }, depth + 1);
        if (inner?.decision === 'deny') return inner;
        asked ??= inner;
      }
    }
  }
  return asked;
}

export function destructiveGuard(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  let verdict: Verdict = null;
  if (input.tool_name === 'Bash') {
    const cwd = input.cwd || input.project_dir || ctx.projectDir;
    // The launch project, not input.project_dir: that one follows the shell's cwd.
    const launch = process.env.CLAUDE_PROJECT_DIR || input.project_dir || cwd;
    const roots = deleteRoots(launch, cwd, input.added_dirs ?? []);
    verdict = judgeCommand(input.tool_input.command || '', { cwd, roots });
  } else if (input.tool_name === 'Write' || input.tool_name === 'Edit') {
    const path = input.tool_input.file_path || '';
    if (PROD_ENV.test(path)) verdict = askEdit(path);
  }
  if (!verdict) return outputSilentSuccess();
  ctx.log('destructive-guard', `${verdict.decision}: ${verdict.reason}`);
  return verdict.decision === 'deny' ? outputDeny(verdict.reason) : outputAsk(verdict.reason);
}
