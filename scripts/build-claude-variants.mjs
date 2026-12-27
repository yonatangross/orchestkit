// Derive the Claude packages after ork is assembled. Each git-subdir install
// must stand alone, with no symlinks or references into a sibling package.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
const source = join(root, 'ork');
const manifest = '.claude-plugin/plugin.json';
const read = file => JSON.parse(readFileSync(join(source, file), 'utf8'));
const write = (dir, file, value) => writeFileSync(join(dir, file), JSON.stringify(value, null, 2) + '\n');
const original = read(manifest);

function packageDir(name, files) {
  const dir = join(root, name);
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
  for (const file of files) cpSync(join(source, file), join(dir, file), { recursive: true });
  return dir;
}

const lite = packageDir('ork-lite', ['LICENSE', 'SECURITY.md', '.claude-plugin/icon.png', 'skills', 'agents', 'shared', 'workflows']);
// Leave version to the tagged marketplace entry. A manifest version wins over it.
const { userConfig, version, ...skills } = original;
const count = readdirSync(join(lite, 'skills'), { withFileTypes: true }).filter(item => item.isDirectory()).length;
write(lite, manifest, { ...skills, description: `OrchestKit includes ${count} skills and the same agents as ork, without hooks or command guards.` });

// review-pr registers its own hook in frontmatter, outside hooks/hooks.json.
const review = join(lite, 'skills/review-pr/SKILL.md');
const text = readFileSync(review, 'utf8');
const block = /^hooks:\n(?:[ \t]+.*\n)+/m;
if (!block.exec(text)?.[0].includes('skill/review-post-gate')) {
  throw new Error('Review hook layout changed. Check the lite build.');
}

// Keep the review instructions in sync with the full edition. A stale edit
// must fail here, before a package with misleading safety claims can ship.
const reviewDir = join(lite, 'skills/review-pr');
function edit(file, changes) {
  const path = join(reviewDir, file);
  let body = readFileSync(path, 'utf8');
  for (const [pattern, replacement, expected = 1] of changes) {
    let matches = 0;
    body = body.replace(pattern, () => { matches++; return replacement; });
    if (matches !== expected) throw new Error(`Stale lite edit in ${file}: ${pattern} matched ${matches} times`);
  }
  writeFileSync(path, body);
}
const warning = 'ork-lite has no posting hook. Follow the read-only rules yourself. Posting requires explicit consent in this turn.';
const notice = /^The review gate is on until .*$/gm;
const clean = 'Start only in a clean session. If a gh token variable is set or the active gh configuration contains hosts.yml, stop before running commands or launching reviewers. Ask the user to restart with the clean launcher.';
edit('SKILL.md', [
  [block, ''],
  [/^\*\*Handle `--done` first\..*$/m, 'If the user types only `/ork:review-pr --done`, explain that there is no hook to release and stop before any tool call.'],
  [notice, warning, 2],
  [/^A report or a refused start leaves the gate on\..*?Posting requires/m, 'Posting requires'],
  [/^\*\*Change for logged-in users\.\*\*.*$/m, clean],
  [/^A nonempty gh token variable .*?Supply/m, 'Supply'],
  ['the post gate allows only simple read-only commands, so', 'use only simple read-only commands, with'],
  ['the post gate denies `claude ultrareview` like every command off its read list, and ', ''],
  [/ because Claude Code drops a forked skill's frontmatter hooks.*$/m, '.'],
  [/: the post gate refuses an Agent .*?one of the two\./, '. Never use team or message tools or any other workflow.'],
  [/^\*\*What the post gate guards\.\*\*.*$/m, '**Review rules for the model.** Use only the tools below. No hook enforces these instructions.'],
  ['| Parent tools | Decision |', '| Parent tools | Instructions |'],
  ['| Pass. File reads', '| File reads'],
  ['| Pass for questions', '| Use for questions'],
  ['Check the command allowlist below.', 'Use only the read commands below.'],
  ['Protected files remain blocked.', 'Never edit protected files.'],
  ['Every MCP tool is denied, on every server,', 'Avoid every MCP tool'],
  [/^A nonempty gh token variable .*?blocks Bash,.*$/m, clean],
  ['Anything else is refused', 'Do not use other tools'],
  ['the post gate denies local tests, lint and builds, so', 'do not run local tests, lint or builds. Treat'],
  ["a proven finding's command is quoted as the reviewer's claim, not as seen.", "a proven finding's command as the reviewer's claim."],
  ['the gate denies a `#` comment', 'omit `#` comments'],
  ['the gated scripts', 'the read scripts'],
  ['which the gated Bash allowlist above denies', 'which you must never run during a review'],
  ['the gate passes --repo only when it is the cwd', 'use --repo only for the cwd'],
  ['the post gate refuses it, since', 'because'],
  ['because the review gate allows only the two review workflows', 'because you must use only the two review workflows'],
  [/^The skill's `skill\/review-post-gate` hook enforces .*$/m,
    'Never run raw `git` or `gh`, including fetch, API calls and comments. Use only the bundled git-read.mjs and gh-read.mjs for those reads. Keep shell reads inside the repository. Stop if repository config or hooks can start programs during a read. Use only the installed review scripts and simple file reads or searches. Never run project code, fetch, change directory, follow links, read environment variables, chain commands, redirect output to files or use shell expansions, inline programs or subshells. Never use a login for reads. Write the review body in a temporary directory. Before invoking the installed post-review.mjs verify the exact PR and flags in the user’s current request, including separate verdict consent. Never retry a refusal another way.'],
  [/The reopened session starts without the gate,.*The gate refuses to resume a previous workflow\./, 'Start a fresh review with `/ork:review-pr`. Never resume a previous workflow.'],
  ['After the user types `/ork:review-pr --done` or clears the conversation', 'In a separate session after the review'],
]);
edit('references/review-report-template.md', [[notice, warning]]);
edit('references/claude-code.md', [[/^YAML `hooks:` .*\nThey use .*run-hook\.mjs.*$/m, warning]]);
edit('references/git-read-wrapper.md', [
  ["the skill's post gate denies every raw `git` call", 'never use raw `git`'],
  ['a key the gate does not list', 'an unlisted key'],
  [/ The gate's repo config check .*$/m, ''],
  [/The gate does not refuse .*?the wrapper overrides/, 'The wrapper overrides'],
  [/ This is the gate's old git list .*$/m, ' Use only the per-verb flags in `VERBS`.'],
  [/^## 3\. How the gate recognises it[^]*?^The review gate is on until .*$/m,
    '## 3. How to call it\n\nUse only the installed git-read.mjs by its exact path in one plain command. Never chain commands, set variables, redirect, expand paths or use a renamed copy.'],
  [/ The gate also refuses when .*$/m, ''],
  ['The gate refuses writes into `PATH` dirs, but a fake', 'Never write to `PATH` directories. A fake'],
]);
edit('references/gh-read-wrapper.md', [
  [/^.*used to run `gh` .*The post gate\n.*\n.*$/m, 'Never run raw `gh`. Use the installed gh-read.mjs in one plain command to keep the operator’s login out of reads.'],
  [/^## The gate[^]*?^## The clean launcher/m, '## The clean launcher\n\n' + clean + '\n'],
  [/ The gate's refusal\nnames this script\./, ''],
  [/^- Claude Code registers a skill's hook[^]*?^  instead\. The gate .*$/m, '- Do not rely on session credentials being isolated. The launcher cannot hide a keychain login.'],
  ['the gated main thread', 'the main thread'],
  ['the gated scripts', 'the read scripts'],
  ['The wrapper and the gate agree on plain words', 'Use plain words'],
  [/^- The release bundle .*\n.*previous gate\.\n/m, ''],
  ['a real compaction after a release, and ', ''],
]);
edit('references/cross-model-refuter.md', [["which review-pr's gated Bash allowlist denies", 'which you must never run during review-pr']]);
for (const file of ['scripts/stage-input.mjs', 'workflows/review-fanout.js']) {
  edit(file, [['the gated main thread', 'the main thread']]);
}
edit('scripts/review-clean.sh', [[/^# The post gate refuses .*$/m, '# Never review in a session that holds a gh credential because']]);
edit('scripts/post-review.mjs', [
  [/ The skill's PreToolUse gate .*\n\/\/ also checks .*$/m, ' Check user consent and flags before invoking this script.'],
  ['the gate reads the first, so a second could differ', 'avoid conflicting values'],
  [/; the gate checks the PR\n.*\n.*session project root\./, '. Verify the PR and project root before posting.'],
  [' (#4677; the post gate refuses a session that does)', ''],
]);
for (const item of readdirSync(reviewDir, { recursive: true, withFileTypes: true })) {
  if (!item.isFile()) continue;
  const path = join(item.parentPath, item.name);
  const claim = /\b(?:(?:post|review)[-\s]+gate|gate\s+(?:denies|refuses|allows|blocks|permits|rejects)|gated\s+Bash|hooks\/bin\/run-hook)\b/i;
  const match = readFileSync(path, 'utf8').match(claim);
  if (match) throw new Error(`Unexpected guard claim in ${path}: ${match[0]}`);
}

for (const [name, note] of Object.entries({
  setup: 'No hooks or guards are installed. Configure skills manually. The “lite” preset below configures full ork and cannot add hooks to ork-lite.',
  doctor: 'No guard or redaction hooks run here. Run the checks manually. Hook diagnostics below describe full ork.',
  memory: 'No hooks save or restore context. Use `handoff <note>` to save it manually and `resume` to read it.',
})) {
  const path = join(lite, 'skills', name, 'SKILL.md');
  const body = readFileSync(path, 'utf8');
  const end = body.indexOf('\n---\n');
  if (end < 0) throw new Error(`Missing frontmatter in ${name}`);
  writeFileSync(path, body.slice(0, end + 5) + '\n> **ork-lite.** ' + note + '\n' + body.slice(end + 5));
}

// The manual memory commands import the handoff parser and writer. Keep
// that module available without registering any lifecycle event.
cpSync(join(source, 'hooks/bin/handoff.mjs'), join(lite, 'shared/handoff.mjs'));
const memory = join(lite, 'skills/memory/scripts/handoff.mjs');
writeFileSync(memory, readFileSync(memory, 'utf8')
  .replace('../../../hooks/bin/handoff.mjs', '../../../shared/handoff.mjs'));
