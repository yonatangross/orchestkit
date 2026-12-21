/**
 * Destructive command guard: stops what has no undo.
 *
 * Deny: recursive rm outside the worktree and temp directories, terraform or
 * tofu destroy, 1Password deletes, removing a production env file.
 * Ask: editing a production env file, a script that cannot be read to the end, or a
 * recursive delete of a path longer than PATH_MAX.
 *
 * A command is judged twice and either reading can stop it: segment by segment
 * (readCommand), then command by command through the shell tree (walkRuns),
 * which follows groups, pipes into a shell, substitutions and find -exec.
 * Text that the tree cannot read asks when it names a program judged here with
 * the option that makes it destructive, so an ordinary `rm -rf` in the same
 * command as syntax the tree refuses asks too. guards.ts denies a line that
 * readCommand cannot read.
 */

import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputAsk, outputDeny, outputSilentSuccess } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import { deleteRoots, isDisposableOrInside, pathProbe, resolveTarget, type PathProbe } from '../lib/delete-scope.js';
import { canExtend, LIMITS, SHELLS, walkRuns, type Limits, type Run } from '../lib/shell-runs.js';
import { LITERAL_DOLLAR, programOf, readCommand, readsScriptFromStdin, shellProgram, type Segment } from '../lib/shell-words.js';

const PROD_ENV = /(?:^|\/)(?:\.env(?:\.[\w-]+)*\.(?:prod|production)(?:\.local)?|(?:prod|production)\.env)$/i;
/** A `$` that was single quoted stands in as a NUL; a shell that reads the text expands it. */
const plain = (text: string): string => text.replaceAll(LITERAL_DOLLAR, '$');

type Verdict = { decision: 'deny' | 'ask'; reason: string } | null;

const deny = (what: string): Verdict => ({
  decision: 'deny',
  reason: `${what}. It has no undo. If you mean it, run it yourself in a terminal.`,
});
const TOO_LONG: Verdict = {
  decision: 'ask',
  reason: 'This command is too long or too nested for the delete check to read to the end. Check what it runs before you allow it.',
};
const askEdit = (path: string): Verdict => ({ decision: 'ask', reason: `This changes a production env file: ${path}` });

interface Scope {
  cwd: string | null;
  roots: string[];
  probe: PathProbe;
  /** A cd went past PATH_MAX: cwd is null because it cannot be known, not because nothing set it. */
  lost?: boolean;
}

interface Rule {
  judge(args: string[], operands: string[], scope: Scope): Verdict;
  /** Words that make the program worth stopping when the text around it cannot be read. */
  named(args: string[]): boolean;
}

const isRecursive = (arg: string): boolean => arg === '--recursive' || /^-[a-zA-Z]*[rR]/.test(arg);
const isProdEnv = (path: string): boolean => PROD_ENV.test(path);

const remove: Rule = {
  named: (args) => args.some((a) => isRecursive(a) || isProdEnv(a)),
  judge(args, operands, scope) {
    const prod = operands.find(isProdEnv);
    if (prod) return deny(`Removing a production env file: ${prod}`);
    if (!args.some(isRecursive)) return null;
    let tooLong = false;
    for (const word of operands) {
      const target = resolveTarget(word, scope.cwd);
      if (target !== null && !isDisposableOrInside(target, scope.roots, scope.probe)) {
        return deny(`Recursive delete outside the worktree: ${target}`);
      }
      // Past PATH_MAX the system cannot name the path, so where the delete lands is not certain.
      tooLong ||= (target?.length ?? 0) > 4096 || (target === null && scope.lost === true && !/^[/~$]/.test(word));
    }
    return tooLong ? TOO_LONG : null;
  },
};
const destroy = (program: string): Rule => ({
  named: (args) => args.some((a) => a === 'destroy' || a === '-destroy'),
  judge: (args, operands) =>
    operands.includes('destroy') || (operands.includes('apply') && args.includes('-destroy')) ? deny(`${program} destroy`) : null,
});
/** A program that can change a production env file: the operands it writes. */
const writer = (files: (args: string[], operands: string[]) => string[]): Rule => ({
  named: (args) => args.some(isProdEnv),
  judge(args, operands) {
    const prod = files(args, operands).find(isProdEnv);
    return prod ? askEdit(prod) : null;
  },
});

/** Every program judged here. The check on unreadable text uses the same list. */
const RULES = new Map<string, Rule>([
  ['rm', remove],
  ['unlink', remove],
  ['terraform', destroy('terraform')],
  ['tofu', destroy('tofu')],
  ['terragrunt', destroy('terragrunt')],
  [
    'op',
    {
      named: (args) => args.includes('delete'),
      judge(_args, operands) {
        const at = operands.indexOf('delete');
        return at > 0 && ['item', 'document', 'vault'].includes(operands[at - 1]) ? deny(`op ${operands[at - 1]} delete`) : null;
      },
    },
  ],
  [
    'vercel',
    {
      named: (args) => args.includes('env') && args.includes('production'),
      judge(_args, operands) {
        const edits = operands[0] === 'env' && ['add', 'rm', 'remove', 'update'].includes(operands[1] ?? '');
        return edits && operands.includes('production') ? { decision: 'ask', reason: 'This changes a Vercel production variable.' } : null;
      },
    },
  ],
  ['tee', writer((_args, operands) => operands)],
  ['truncate', writer((_args, operands) => operands)],
  ['sed', writer((args, operands) => (args.some((a) => a.startsWith('-i') || a === '--in-place') ? operands : []))],
  ['cp', writer((_args, operands) => operands.slice(-1))],
  ['mv', writer((_args, operands) => operands)],
]);

/** What one command does by itself. */
function judgeRun({ program, args, writes }: Pick<Run, 'program' | 'args' | 'writes'>, scope: Scope): Verdict {
  const operands = args.filter((a) => !a.startsWith('-'));
  if (program === 'cd') {
    scope.cwd = operands.length === 1 ? resolveTarget(operands[0], scope.cwd) : null;
    if (scope.cwd !== null) scope.lost = false;
    return null;
  }
  const verdict = RULES.get(program)?.judge(args, operands, scope);
  if (verdict) return verdict;
  const written = writes.find(isProdEnv);
  return written ? askEdit(written) : null;
}

function judgeSegment(seg: Segment, scope: Scope, depth: number): Verdict {
  const { program, args } = programOf(seg.words);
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
  return judgeRun({ program, args, writes: seg.writes }, scope);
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

/** The program in unreadable text that a rule names, in one command with the words that rule looks for. */
function namedIn(text: string): string | null {
  const joined = text.replace(/\\\n/g, '');
  // With and without escapes as spaces: `$'a\nrm'` holds the name after a line break, `r\m` across one.
  for (const bare of [joined.replace(/['"\\]/g, ''), joined.replace(/\\[a-zA-Z]/g, ' ').replace(/['"\\]/g, '')]) {
    for (const line of bare.split(/[\n;&|]/)) {
      const words = line.split(/[\s()<>{}`,=$]+/);
      const programs = words.map((word) => word.slice(word.lastIndexOf('/') + 1));
      for (const [program, rule] of RULES) {
        const at = programs.indexOf(program);
        if (at >= 0 && rule.named(words.slice(at + 1))) return program;
      }
    }
  }
  return null;
}

/** What one file system call costs against the walk's work limit: as much as an argument. */
const ARG_COST_OF_A_CALL = 64;

/** Judges every command the shell tree shows, in the order it runs, in one of the two readings of walkRuns. */
function judgeRuns(command: string, scope: Scope, extended: boolean, limits: Limits): Verdict {
  let denied: Verdict = null;
  let asked: Verdict = null;
  const note = (verdict: Verdict): void => {
    if (verdict?.decision === 'deny') denied ??= verdict;
    else asked ??= verdict;
  };
  const outer: Array<Pick<Scope, 'cwd' | 'lost'>> = [];
  // File system calls made while judging count against the walk's limits.
  let charge: (cost: number) => void = () => {};
  const walked: Scope = { ...scope, probe: { cache: scope.probe.cache, step: () => charge(ARG_COST_OF_A_CALL) } };
  walkRuns(command, {
    run(run, chargeRun) {
      charge = chargeRun;
      note(judgeRun(run, walked));
      // A longer path than PATH_MAX makes the shell's cd fail, so where it runs is not known.
      if ((walked.cwd?.length ?? 0) > 4096) {
        walked.cwd = null;
        walked.lost = true;
      }
    },
    unreadable(text) {
      const program = namedIn(text);
      if (program !== null) note({ decision: 'ask', reason: `This command could not be read in full and it names ${program}. Check what it runs before you allow it.` });
    },
    limit: () => note(TOO_LONG),
    enter: () => outer.push({ cwd: walked.cwd, lost: walked.lost }),
    leave() {
      Object.assign(walked, outer.pop() ?? { cwd: null, lost: false });
    },
  }, limits, extended);
  return denied ?? asked;
}

export function destructiveGuard(input: HookInput, ctx: HookContext = NOOP_CTX, limits: Limits = LIMITS): HookResult {
  let verdict: Verdict = null;
  if (input.tool_name === 'Bash') {
    const cwd = input.cwd || input.project_dir || ctx.projectDir;
    // The launch project, not input.project_dir: that one follows the shell's cwd.
    const launch = process.env.CLAUDE_PROJECT_DIR || input.project_dir || cwd;
    const roots = deleteRoots(launch, cwd, input.added_dirs ?? []);
    const command = input.tool_input.command || '';
    // One cache of resolved paths for both readings: the roots and repeated targets resolve once.
    const probe = pathProbe();
    verdict = judgeCommand(command, { cwd, roots, probe });
    // Each reading can only make the verdict stricter: text as written, then with what the extended walk adds.
    for (const extended of canExtend(command) ? [false, true] : [false]) {
      if (verdict?.decision === 'deny') break;
      const read = judgeRuns(command, { cwd, roots, probe }, extended, limits);
      if (read?.decision === 'deny' || verdict === null) verdict = read;
    }
  } else if (input.tool_name === 'Write' || input.tool_name === 'Edit') {
    const path = input.tool_input.file_path || '';
    if (PROD_ENV.test(path)) verdict = askEdit(path);
  }
  if (!verdict) return outputSilentSuccess();
  ctx.log('destructive-guard', `${verdict.decision}: ${verdict.reason}`);
  return verdict.decision === 'deny' ? outputDeny(verdict.reason) : outputAsk(verdict.reason);
}
