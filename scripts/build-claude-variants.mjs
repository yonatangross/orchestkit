// Derive the Claude packages after ork is assembled. Each git-subdir install
// must stand alone, with no symlinks or references into a sibling package.
import { createHash } from 'node:crypto';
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
// Pin whole sections that the lite instructions replace. A successful
// pattern match alone would silently discard new rules inside the section.
function checked(pattern, digest) {
  return { pattern, digest };
}
function edit(file, changes) {
  const path = join(reviewDir, file);
  let body = readFileSync(path, 'utf8');
  for (const [rule, replacement, expected = 1] of changes) {
    const pattern = rule.pattern ?? rule;
    let matches = 0;
    body = body.replace(pattern, matched => {
      matches++;
      if (rule.digest) {
        const hash = createHash('sha256').update(matched).digest('hex');
        if (hash !== rule.digest) {
          throw new Error(`Changed review text in src/skills/review-pr/${file} at "${matched.split('\n')[0].slice(0, 64)}". ` +
            `Read the changed section and preserve new rules in lite, then replace ${rule.digest} with ${hash} in build-claude-variants.mjs.`);
        }
      }
      return replacement;
    });
    if (matches !== expected) throw new Error(`Stale lite edit in ${file}: ${pattern} matched ${matches} times`);
  }
  writeFileSync(path, body);
}
const warning = 'ork-lite has no posting hook. Follow the read-only rules yourself. Posting requires explicit consent in this turn.';
const notice = checked(/^The review gate is on until .*$/gm,
  'e12b4f84ac5cea893a8cdb47ca6664f16a3f94606bf9f561ef8aa673c0f871a6');
const clean = 'If you do not know that this session was started with the clean launcher, ask the user before you start. If they cannot confirm it, stop and ask them to restart with the clean launcher.';
edit('SKILL.md', [
  [block, ''],
  [' | --done"', '"'],
  ['slash routing, YAML hook loaders, and', 'slash routing and'],
  ['are outside the command allowlist', 'must not be used during a review'],
  [checked(/^\*\*Handle `--done` first\..*$/m,
    '2f6311fd6c4fdb0bd95974c5415f8171710bfd822dffd15abdcc9071216b7a00'), 'If the user types only `/ork:review-pr --done`, explain that there is no hook to release and stop before any tool call.'],
  [notice, warning, 2],
  [checked(/^A report or a refused start leaves the gate on\..*?Posting requires/m,
    'fa9958a7a263415c743b2cd9b972d450bc19561b4669ba86d52fe7c9ed441008'), 'Posting requires'],
  [checked(/^\*\*Change for logged-in users\.\*\*.*$/m,
    'f94651e9c06e90f106b2523427d72e15c5b39bbfe8430fa787877128082b9a80'), clean],
  [/^A nonempty gh token variable .*?Supply/m, 'Supply'],
  ['the post gate allows only simple read-only commands, so', 'use only simple read-only commands, with'],
  ['the post gate denies `claude ultrareview` like every command off its read list, and ', ''],
  [checked(/ because Claude Code drops a forked skill's frontmatter hooks.*$/m,
    'c147873162c5f69ced24887130557a91dbf29fdf13369c40c5f30b8379ca96b9'), '.'],
  [/: the post gate refuses an Agent .*?one of the two\./, '. Never use team or message tools or any other workflow.'],
  [checked(/^\*\*What the post gate guards\.\*\*.*$/m,
    '2fda00343bae144d455c76612bdaebd9ac6f9b4bfdb3befc1827dbfdbf1d55a6'), '**Review rules for the model.** Use only the tools below. No hook enforces these instructions.'],
  ['| Parent tools | Decision |', '| Parent tools | Instructions |'],
  ['| Pass. File reads', '| File reads'],
  ['| Pass for questions', '| Use for questions'],
  ['Check the command allowlist below.', 'Use only the read commands below.'],
  ['Protected files remain blocked.', 'Never edit protected files.'],
  ['Every MCP tool is denied, on every server,', 'Avoid every MCP tool'],
  [checked(/^A nonempty gh token variable .*?blocks Bash,.*$/m,
    'b139a0bae08e24dade8ee6a9a811c0573566b9bb1ed0aad9b1f989e803b88ca7'), clean],
  ['Anything else is refused', 'Do not use other tools'],
  ['the post gate denies local tests, lint and builds, so', 'do not run local tests, lint or builds. Treat'],
  ["a proven finding's command is quoted as the reviewer's claim, not as seen.", "a proven finding's command as the reviewer's claim."],
  ['the gate denies a `#` comment', 'omit `#` comments'],
  ['the gated scripts', 'the read scripts'],
  ['which the gated Bash allowlist above denies', 'which you must never run during a review'],
  ['the gate passes --repo only when it is the cwd', 'use --repo only for the cwd'],
  ['never `git fetch`: the post gate refuses it, since', 'never use `git fetch` because'],
  ['because the review gate allows only the two review workflows', 'because you must use only the two review workflows'],
  [checked(/^The skill's `skill\/review-post-gate` hook enforces .*$/m,
    'a82172c695a1521c3b50597401f6a732588fabb6caacf64eae97a8761c3a8ad2'),
    'Never run raw `git` or `gh`, including fetch, API calls and comments. Use only the bundled git-read.mjs and gh-read.mjs for those reads. Keep shell reads inside the repository. Stop if repository config or hooks can start programs during a read. Use only the installed review scripts and simple file reads or searches. Never run project code, fetch, change directory, follow links, read environment variables, chain commands, redirect output to files or use shell expansions, inline programs or subshells. Never use a login for reads. Write the review body in a temporary directory. Before invoking the installed post-review.mjs verify the exact PR and flags in the user’s current request, including separate verdict consent. Never retry a refusal another way.'],
  [/The reopened session starts without the gate,.*The gate refuses to resume a previous workflow\./, 'Start a fresh review with `/ork:review-pr`. Never resume a previous workflow.'],
  ['After the user types `/ork:review-pr --done` or clears the conversation', 'In a separate session after the review'],
]);
edit('references/review-report-template.md', [[notice, warning]]);
edit('references/claude-code.md', [
  ['slash routing, YAML hook loaders, and', 'slash routing and'],
  [/^YAML `hooks:` .*\nThey use .*run-hook\.mjs.*$/m, warning]]);
edit('references/git-read-wrapper.md', [
  ["the skill's post gate denies every raw `git` call", 'never use raw `git`'],
  ['a key the gate does not list', 'an unlisted key'],
  [checked(/ The gate's repo config check .*$/m,
    '66ba3685c2bdea19ebf5b53bf71a1ff5ec15dc987bf01e4f16bfa2300bbbceaa'), ''],
  [/The gate does not refuse .*?the wrapper overrides/, 'The wrapper overrides'],
  [checked(/ This is the gate's old git list .*$/m,
    'ee3935103dfecc3a24a4ae83a66234e74ef1e990ef8c086ea8441d15d34a5b81'), ' Use only the per-verb flags in `VERBS`.'],
  [checked(/^## 3\. How the gate recognises it[^]*?^The review gate is on until .*$/m,
    '8a3776f6d7505dafcccc8edf8c4fa29f8e442cb46496bf23a1ba307ce0b525bd'),
    '## 3. How to call it\n\nUse only the installed git-read.mjs by its exact path in one plain command. Never chain commands, set variables, redirect, expand paths or use a renamed copy.'],
  [checked(/ The gate also refuses when .*$/m,
    '30bfe3a5df115e6b2585b9de18bc3cc403812aa1693742380440ccb3ee6a94f7'), ''],
  ['The gate refuses writes into `PATH` dirs, but a fake', 'Never write to `PATH` directories. A fake'],
]);
edit('references/gh-read-wrapper.md', [
  [/^.*used to run `gh` .*The post gate\n.*\n.*$/m, 'Never run raw `gh`. Use the installed gh-read.mjs in one plain command to keep the operator’s login out of reads.'],
  [checked(/^## The gate[^]*?^## The clean launcher/m,
    'e71f379ad5e43a06f43b17c5a158851580865682b726bd089c7d870a399369c5'), '## The clean launcher\n\n' + clean + '\n'],
  [/ The gate's refusal\nnames this script\./, ''],
  [checked(/^- Claude Code registers a skill's hook[^]*?^  instead\. The gate .*$/m,
    '3d366e56e5ba025e5727f04aa64df2b974c0537412472f2032c0cc167021841d'), '- Do not rely on session credentials being isolated. The launcher cannot hide a keychain login.'],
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
edit('../../workflows/review-fanout.js', [['the gated main thread', 'the main thread']]);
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
  const claim = /\b(?:(?:post|review)[-\s]+gate|gate\s+(?:denies|refuses|allows|blocks|permits|rejects|stops|will|checks)|hook\s+(?:blocks|denies|stops)|enforced\s+in\s+code|gated\s+(?:Bash|scripts|main)|hooks\/bin\/run-hook)\b/i;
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
