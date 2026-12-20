import { describe, expect, it } from 'vitest';
import { LITERAL_DOLLAR, outerExpanded, readings } from '../../lib/shell-words.js';

const L = LITERAL_DOLLAR;

// The text a second shell reads after the first expanded it (#5688). Input: a word as the first shell leaves it,
// a literal `$` as LITERAL_DOLLAR. Output: text in which every live reference is still live for the second reader.
describe('outerExpanded', () => {
  it.each([
    ['no dollar', 'echo hi', 'echo hi'],
    ['a live reference', 'echo $T', 'echo $T'],
    ['one backslash before a live reference loses it', 'echo \\$T', 'echo $T'],
    ['two backslashes stay', 'echo \\\\$T', 'echo \\\\$T'],
    ['three backslashes lose one', 'echo \\\\\\$T', 'echo \\\\$T'],
    ['a braced reference', 'echo \\${T}', 'echo ${T}'],
    ['a live reference in single quotes', "echo '$T'", `echo ''"$T"''`],
    ['a live reference in double quotes', 'echo "\\$T"', 'echo "$T"'],
    ['a live reference in ANSI-C quotes', "echo $'a$T'", `echo $'a'"$T"$''`],
    ['a literal dollar becomes a dollar', `echo \\${L}T`, 'echo \\$T'],
    ['a literal dollar in single quotes', `echo '${L}T'`, "echo '$T'"],
    ['a dollar that is no reference', 'echo $ x', 'echo $ x'],
  ])('%s', (_name, text, expected) => {
    expect(outerExpanded(text)).toBe(expected);
  });

  it('stays linear on a long run of unclosed references', () => {
    const started = process.cpuUsage();
    outerExpanded('${'.repeat(60_000));
    const { user, system } = process.cpuUsage(started);
    expect((user + system) / 1000).toBeLessThan(1000);
  }, 30_000);
});

describe('readings', () => {
  it('gives the text as written first, and the second reading only when it differs', () => {
    expect(readings('echo $T', () => {})).toEqual(['echo $T']);
    expect(readings("# it's\necho $T", () => {})).toEqual(["# it's\necho $T", `# it's\necho '"$T"'`]);
  });

  it('charges every character once, and stops when the charge throws', () => {
    let charged = 0;
    readings('$1'.repeat(50_000), (cost) => (charged += cost));
    expect(charged).toBe(100_000);
    let calls = 0;
    const stop = (): void => {
      calls++;
      throw new Error('stop');
    };
    expect(() => readings('$1'.repeat(50_000), stop)).toThrow('stop');
    expect(calls).toBe(1);
  });
});
