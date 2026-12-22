/** Commands close to a limit of the walk (#5688). Read by the unit tests and by scripts/ci/guard-verdict-diff.mjs. */

/**
 * `words` short arguments, then a here-string that holds a live `$`, then a delete only the walk finds. At about
 * 13,000 words the walk spends its last work on the delete, so a reading that spends more asks where it should deny.
 */
export const nearWorkLimit = (words: number): string => `ls ${'b '.repeat(words)}; cat <<< "${'x'.repeat(60_000)}$Q"; su -c 'rm -rf ~'`;

/** The word counts the unit test pins, on both sides of the limit. */
export const NEAR_LIMIT_WORDS = [10_000, 12_000, 12_800, 13_000, 13_200, 13_400, 13_600, 13_800, 14_000, 16_000];

/** Long scripts that a second shell reads, full of live references or backslashes, before a delete. */
export const longScripts = (length: number): { name: string; command: string }[] => {
  const fill = (unit: string): string => unit.repeat(Math.floor(length / unit.length));
  return [
    { name: 'references in a -c script', command: `bash -c "${fill('$1')}; rm -rf ~"` },
    { name: 'references in a here-string', command: `bash <<< "${fill('$1')}; rm -rf ~"` },
    { name: 'quoted references in a -c script', command: `bash -c "${fill("'$A' ")}; rm -rf ~"` },
    { name: 'backslashes before references', command: `bash -c "${fill('\\\\\\\\$A')}; rm -rf ~"` },
    { name: 'one run of backslashes', command: `bash -c "${fill('\\\\')}$A; rm -rf ~"` },
    { name: 'references in a heredoc', command: `bash <<EOF\n${fill('$1')}\nrm -rf ~\nEOF` },
    { name: 'open braces', command: `bash -c "${fill('${')}; rm -rf ~"` },
    { name: 'references after a form the tree refuses', command: `[[ $f == *.ts ]]; bash -c "${fill('$1')}; rm -rf ~"` },
  ];
};

/** Near the stdin cap, with a final command the headless guard must hold. */
export function guardBudgetCases(): { name: string; command: string }[] {
  return [
    ['quoted words', `echo ${"'a' ".repeat(125_000)}`],
    ['inline scripts', "sh -c 'true'; ".repeat(35_000)],
    ['padded segments', ' '.repeat(400_000) + 'true; '.repeat(16_000)],
    ['repeated names', `echo ${'nc '.repeat(166_000)}`],
  ].map(([name, text]) => ({ name, command: `${text}; terraform apply` }));
}
