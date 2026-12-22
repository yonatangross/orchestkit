// Deny-to-allow mutants for the guard scorecard. Ported from the wave 1e probe (TESTDIET), same
// edits, same ids. A mutant is one text edit to a guard source file (paths relative to src/hooks).
// The scorecard applies it, runs the guard's runner replay suite, and counts the mutant as killed
// only when that suite reports failed tests. A build crash or a timeout is ERROR, never a kill.
//
// `counted: false` marks a mutant that makes the guard over-block instead of letting a deny
// through (G15). It is listed on the page and left out of the kill rate.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const EGRESS_SRC = 'src/pretool/bash/network-egress-guard.ts';
const GATE = 'src/skill/review-post-gate.ts';
const OPT = 'src/lib/review-opt-in.ts';
const RUN = 'bin/run-hook.mjs';

/** Every mutant needs its find string to occur exactly once, or the mutant is ERROR (pattern drift). */
export function egressMutants(hooksDir) {
  const orig = readFileSync(join(hooksDir, EGRESS_SRC), 'utf8');
  const blockStart = orig.indexOf('const DENY_REGEX');
  const blockEnd = orig.indexOf('];', blockStart);
  const block = blockStart >= 0 && blockEnd > blockStart ? orig.slice(blockStart, blockEnd) : '';
  // A rule is a regex literal, or an object with a test function when a plain regex is too slow.
  const rules = [...block.matchAll(/^(\s+re: )(\/.*\/[a-z]*|\{ test: \w+ \})(,)$/gm)];
  const out = [];
  rules.forEach((m, i) => {
    const label = (block.slice(m.index + m[0].length).match(/label: '([^']*)'/) || [, ''])[1].slice(0, 40);
    out.push({
      id: `E${String(i + 1).padStart(2, '0')}`,
      what: `deny rule ${i + 1} off (${label})`,
      file: EGRESS_SRC,
      // the regex literal is not unique in the file, so the edit is anchored on the whole `re:` line
      find: m[0],
      replace: `${m[1]}/(?!)/${m[3]}`,
    });
  });
  const n = rules.length;
  const id = (k) => `E${String(n + k).padStart(2, '0')}`;
  out.push(
    { id: id(1), what: 'deny loop skipped', file: EGRESS_SRC, find: 'for (const { re, label } of DENY_REGEX) {', replace: 'for (const { re, label } of [] as typeof DENY_REGEX) {' },
    { id: id(2), what: 'regex deny returns allow', file: EGRESS_SRC, find: 'return outputDeny(\n        `Blocked remote-code-execution pattern: ${label}', replace: 'return outputSilentSuccess(\n        `Blocked remote-code-execution pattern: ${label}' },
    { id: id(3), what: 'pipe scan deny returns allow', file: EGRESS_SRC, find: 'return outputDeny(\n      `Blocked remote-code-execution pattern: ${label}', replace: 'return outputSilentSuccess(\n      `Blocked remote-code-execution pattern: ${label}' },
    { id: id(4), what: 'pipe scan off', file: EGRESS_SRC, find: 'if (scanFetcherInterpreterPipes(raw, () => baseCandidates)) {', replace: 'if (false && scanFetcherInterpreterPipes(raw, () => baseCandidates)) {' },
    { id: id(5), what: 'scan view empty', file: EGRESS_SRC, find: 'const denyScan = normalizeSingle(egressDenyScanView(heredocBlanked));', replace: "const denyScan = '';" },
    { id: id(6), what: 'reason prefix changed', file: EGRESS_SRC, find: "Blocked remote-code-execution pattern: ${label}\\n\\n` +\n          'Fetching", replace: "Fetch-and-run pattern: ${label}\\n\\n` +\n          'Fetching" },
  );
  return out;
}

export const GATE_MUTANTS = [
  { id: 'G01', what: 'raw write check off', file: GATE, find: '  const why = rawWriteReason(command);\n  if (why) {', replace: '  const why = rawWriteReason(command);\n  if (false && why) {' },
  { id: 'G02', what: 'opt-in not required', file: GATE, find: 'if (!optIn.post) {', replace: 'if (false) {' },
  { id: 'G03', what: 'PR tie off', file: GATE, find: 'if (pr === null || !optIn.prs.includes(pr)) {', replace: 'if (false) {' },
  { id: 'G04', what: 'project root check off', file: GATE, find: 'if (PR_NUM.test(pr) && !sameDir(input.cwd, ctx.projectDir)) {', replace: 'if (false) {' },
  { id: 'G05', what: 'post-verdict check off', file: GATE, find: 'if (/post-verdict|approve|request-changes/i.test(command) && !optIn.postVerdict) {', replace: 'if (false) {' },
  { id: 'G06', what: '--repo flag check off', file: GATE, find: 'if (REPO_FLAG.test(command)) {', replace: 'if (false) {' },
  { id: 'G07', what: 'transcript path in command off', file: GATE, find: 'pathFold(command).includes(pathFold(input.transcript_path))', replace: 'false' },
  { id: 'G08', what: 'control file hit off', file: GATE, find: "    if (hits.includes('config')) return deny(ctx, input, TRANSCRIPT_DENY);\n", replace: '' },
  {
    id: 'G09',
    what: 'plain call check off',
    file: GATE,
    find: "  if (!PLAIN_CALL.test(command.trim())) {\n    return deny(\n      ctx,\n      input,\n      'Call post-review.mjs",
    replace: "  if (false) {\n    return deny(\n      ctx,\n      input,\n      'Call post-review.mjs",
  },
  { id: 'G10', what: 'pinned script off', file: GATE, find: 'if (!root || path !== `${root}/${SCRIPT_REL}`) {', replace: 'if (false) {' },
  { id: 'G11', what: 'every MCP tool allowed', file: GATE, find: "  if (name.startsWith('mcp__')) {\n    return deny(", replace: "  if (name.startsWith('mcp__')) {\n    return outputSilentSuccess();\n  }\n  if (false) {\n    return deny(" },
  { id: 'G12', what: 'empty command allowed', file: GATE, find: 'if (!command) return deny(', replace: 'if (false) return deny(' },
  { id: 'G13', what: 'every deny becomes allow', file: GATE, find: 'function keepTurnDeny(reason: string): HookResult {\n  return outputDeny(`${reason} The review gate is on.', replace: 'function keepTurnDeny(reason: string): HookResult {\n  return outputSilentSuccess();\n  void (`${reason} The review gate is on.' },
  { id: 'G14', what: 'Write to transcripts dir allowed', file: GATE, find: "if (hit === 'config' || isTranscript) return deny(ctx, input, TRANSCRIPT_DENY);", replace: 'if (false) return deny(ctx, input, TRANSCRIPT_DENY);' },
  {
    id: 'G15',
    what: 'guard call shape rule off (over-blocks reads, not a deny turned allow)',
    file: GATE,
    find: '  if (!GUARD_CALL.test(command.trim())) {\n    // Named but not run',
    replace: '  if (false) {\n    // Named but not run',
    counted: false,
  },
  { id: 'G16', what: 'duplicate uuid accepted (the tampering case reaches the dedupe but the index check stops an appended duplicate; the uncovered case is a duplicate with one new row between it and the row naming it as parent)', file: OPT, find: '    if (rows.has(row.uuid)) return;\n', replace: '' },
  { id: 'G17', what: 'isMeta lines count as typed (typedArgs accepts them and the walk stops at a string isMeta row; array-content skill bodies are still skipped)', file: OPT, find: "  if (row.type !== 'user' || row.isMeta || row.isSynthetic || row.isCompactSummary ||\n      row.sourceToolUseID || row.source_tool_use_id || message?.role !== 'user' || typeof message.content !== 'string') return null;\n  if (row.pastedContents && Object.keys(row.pastedContents).length) return null;\n  const match = message.content.match(TYPED);\n  return match ? (match[1] ?? '').split(/\\s+/).filter(Boolean) : null;\n}\n\n/** No earlier prompt, compaction summary or previous release can authorize posting. */\nexport function chainUserCommandArgs(path: string | undefined, toolId: string | undefined): string[] | null {\n  for (const row of callChain(path, toolId, 'post')) {\n    if (row.isCompactSummary) return null;\n    if (row.type !== 'user' || row.isMeta) continue;\n", replace: "  if (row.type !== 'user' || row.isSynthetic || row.isCompactSummary ||\n      row.sourceToolUseID || row.source_tool_use_id || message?.role !== 'user' || typeof message.content !== 'string') return null;\n  if (row.pastedContents && Object.keys(row.pastedContents).length) return null;\n  const match = message.content.match(TYPED);\n  return match ? (match[1] ?? '').split(/\\s+/).filter(Boolean) : null;\n}\n\n/** No earlier prompt, compaction summary or previous release can authorize posting. */\nexport function chainUserCommandArgs(path: string | undefined, toolId: string | undefined): string[] | null {\n  for (const row of callChain(path, toolId, 'post')) {\n    if (row.isCompactSummary) return null;\n    if (row.type !== 'user' || (row.isMeta && typeof row.message?.content !== 'string')) continue;\n" },
  { id: 'G18', what: 'unreadable input passes (stdin end, parse failure)', file: RUN, find: "if (securityHook) answerBlocked('could not read its input');\n      // JSON parse error", replace: 'void 0;\n      // JSON parse error' },
  { id: 'G19', what: 'unreadable input passes (stdin error; unkillable by design: onStdinError runs runHook(normalizeInput({})), which sets __orkEmptyPayload, and the ~1124 check still blocks a security hook)', file: RUN, find: "    if (securityHook) answerBlocked('could not read its input');\n    runHook(normalizeInput({}));", replace: '    void 0;\n    runHook(normalizeInput({}));', counted: false },
  { id: 'G20', what: 'unreadable input passes (invalid or empty payload)', file: RUN, find: "      answerBlocked('could not read its input');\n    }\n  }", replace: '      void 0;\n    }\n  }' },
];
