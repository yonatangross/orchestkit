/**
 * The only commands headless deferral holds less than its scan says (#5688). The scan over-reads: it takes a
 * heredoc as reaching any later shell, and backticks as running inside single quotes. Both catch commands that
 * do run, so neither is relaxed in general. Each form here is the whole command, stated exactly, and names text
 * that nothing in the command runs. A command that differs in any way keeps the hold.
 *
 * scripts/ci/guard-verdict-diff.mjs states the same two forms on its own, and fails when this file lets more through.
 */

/** A file in the working directory, below it or in /tmp: no option, no `..`, no device, no expansion. */
const FILE = String.raw`(?:/tmp/)?[A-Za-z0-9_][\w.-]*(?:/[A-Za-z0-9_][\w.-]*)*`;
/**
 * The later shell is given one echo of plain words, which is a builtin and reads nothing. No other script will do:
 * a bare word is a program, and many programs run a file of a set name from the directory they start in.
 */
const SCRIPT = 'echo(?: [A-Za-z0-9_]+)+';
const PIPELINE = `echo (?:${SCRIPT}|'${SCRIPT}') \\| (?:bash|sh)`;

const HEREDOC = new RegExp(String.raw`^cat (?:> ?(?<f1>${FILE}) <<'(?<d1>[A-Z]+)'|<<'(?<d2>[A-Z]+)' > ?(?<f2>${FILE}))\n(?<rest>[\s\S]*)$`);
const HERE_STRING = new RegExp(String.raw`^cat > ?(?<file>${FILE}) <<< ?'[^']*'\n(?<pipeline>${PIPELINE})$`);
const ONLY_PIPELINE = new RegExp(`^${PIPELINE}$`);
const COMMIT = /^git commit(?: -m '[^']*')+$/;

/** The written file may not be the shell that runs next. Compared without case, as some disks do. */
const isShell = (file: string): boolean => ['bash', 'sh'].includes(file.slice(file.lastIndexOf('/') + 1).toLowerCase());

/**
 * The command without its inert text, for the scan to read instead, or null when the command is not one of:
 *  - `cat > FILE` with a quoted heredoc or a single-quoted here-string, then `echo echo WORDS | bash` (or sh);
 *  - `git commit -m '..'`, with one or more single-quoted messages, at least one of them with a backtick.
 */
export function withoutInertText(command: string): string | null {
  if (/[\r\0]/.test(command)) return null;
  const text = command.replace(/\n$/, '');
  if (COMMIT.test(text)) return text.includes('`') ? 'git commit' : null;

  const string = HERE_STRING.exec(text)?.groups;
  if (string) return isShell(string.file) ? null : `cat > ${string.file}\n${string.pipeline}`;

  const heredoc = HEREDOC.exec(text)?.groups;
  if (!heredoc) return null;
  const lines = heredoc.rest.split('\n');
  const end = lines.indexOf(heredoc.d1 ?? heredoc.d2);
  const pipeline = end < 0 ? '' : lines.slice(end + 1).join('\n');
  const file = heredoc.f1 ?? heredoc.f2;
  return ONLY_PIPELINE.test(pipeline) && !isShell(file) ? `cat > ${file}\n${pipeline}` : null;
}
