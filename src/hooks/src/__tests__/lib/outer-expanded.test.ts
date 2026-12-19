import { describe, expect, it } from 'vitest';
import { LITERAL_DOLLAR, outerExpanded } from '../../lib/shell-words.js';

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
});
