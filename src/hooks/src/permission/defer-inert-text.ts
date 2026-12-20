/**
 * The only commands headless deferral holds less than its scan says (#5688). The scan over-reads: it takes a
 * heredoc as reaching any later shell, and backticks as running inside single quotes. Both catch commands that
 * do run, so neither is relaxed in general. Each form here is the whole command, stated exactly, and names text
 * that nothing in the command runs. A command that differs in any way keeps the hold.
 */

/** A file in the working directory, below it or in /tmp: no option, no `..`, no device, no expansion. */
const FILE = String.raw`(?:/tmp/)?[A-Za-z0-9_][\w.-]*(?:/[A-Za-z0-9_][\w.-]*)*`;
/** What the later shell is given: one bare word, or echo and bare words. It names no path, so it runs no file by path. */
const SCRIPT = String.raw`(?:[A-Za-z0-9_]+|echo(?: [A-Za-z0-9_]+)+)`;
const PIPELINE = String.raw`(?:echo|printf) (?:(?<bare>${SCRIPT})|'(?<quoted>${SCRIPT})(?:\\n)?') \| (?:bash|sh)`;

const HEREDOC = new RegExp(String.raw`^cat (?:> ?(?<f1>${FILE}) <<'(?<d1>[A-Z]+)'|<<'(?<d2>[A-Z]+)' > ?(?<f2>${FILE}))\n(?<rest>[\s\S]*)$`);
const HERE_STRING = new RegExp(String.raw`^cat > ?(?<file>${FILE}) <<< ?'[^']*'\n(?<pipeline>${PIPELINE})$`);
const ONLY_PIPELINE = new RegExp(`^${PIPELINE}$`);
const COMMIT = /^git commit(?: -m '[^']*')+$/;

/** The later shell looks a bare word up as a program, so neither that word nor the shell may name the file just written. */
const runsFile = (file: string, groups: Record<string, string | undefined>): boolean =>
  ['bash', 'sh', groups.bare ?? groups.quoted].includes(file.slice(file.lastIndexOf('/') + 1));

/**
 * The command without its inert text, for the scan to read instead, or null when the command is not one of:
 *  - `cat > FILE` with a quoted heredoc or a single-quoted here-string, then `echo WORDS | bash` (or printf, sh);
 *  - `git commit -m '..'`, with one or more single-quoted messages.
 */
export function withoutInertText(command: string): string | null {
  if (/[\r\0]/.test(command)) return null;
  const text = command.replace(/\n$/, '');
  if (COMMIT.test(text)) return 'git commit';

  const string = HERE_STRING.exec(text)?.groups;
  if (string) return runsFile(string.file, string) ? null : `cat > ${string.file}\n${string.pipeline}`;

  const heredoc = HEREDOC.exec(text)?.groups;
  if (!heredoc) return null;
  const lines = heredoc.rest.split('\n');
  const end = lines.indexOf(heredoc.d1 ?? heredoc.d2);
  const pipeline = end < 0 ? '' : lines.slice(end + 1).join('\n');
  const groups = ONLY_PIPELINE.exec(pipeline)?.groups;
  const file = heredoc.f1 ?? heredoc.f2;
  return groups && !runsFile(file, groups) ? `cat > ${file}\n${pipeline}` : null;
}
