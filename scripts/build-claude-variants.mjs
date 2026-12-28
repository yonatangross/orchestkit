// Derive the Claude packages after ork is assembled. Each git-subdir install
// must stand alone, with no symlinks or references into a sibling package.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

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

// A new top-level entry in ork must be sorted into one of the two lists.
const shipped = ['LICENSE', 'SECURITY.md', '.claude-plugin', 'skills', 'agents', 'shared', 'workflows'];
const fullOnly = ['.cursor-plugin', 'README.md', 'REMOVED.md', 'hooks', 'plugin.json'];
const unsorted = readdirSync(source).filter(name => name !== '.DS_Store' && ![...shipped, ...fullOnly].includes(name));
if (unsorted.length) throw new Error(`Decide if ork-lite ships ${unsorted.join(', ')}, then list it in build-claude-variants.mjs.`);

const lite = packageDir('ork-lite', shipped.map(name => name === '.claude-plugin' ? '.claude-plugin/icon.png' : name));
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
    const all = typeof pattern === 'string' || pattern.global
      ? pattern : new RegExp(pattern.source, pattern.flags + 'g');
    let matches = 0;
    body = body.replaceAll(all, matched => {
      matches++;
      if (rule.digest) {
        const hash = createHash('sha256').update(matched).digest('hex');
        if (hash !== rule.digest) {
          const origin = file === '../../shared/handoff.mjs' ? 'src/hooks/bin/handoff.mjs' : join('src/skills/review-pr', file);
          throw new Error(`Changed review text in ${origin} at "${matched.split('\n')[0].slice(0, 64)}". ` +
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
  [checked(block,
    '696d52a3f6a8ab2972d1463424611e8428a9329789922b4c947c052005bdfbca'), ''],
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
  [checked(/^A nonempty gh token variable .*?Supply/m,
    '7a004379439c7bdc03807eada6faabfe7628ce65435a0d1529d80190451a4398'), 'Supply'],
  ['the post gate allows only simple read-only commands, so', 'use only simple read-only commands, with'],
  ['the post gate denies `claude ultrareview` like every command off its read list, and ', ''],
  [checked(/ because Claude Code drops a forked skill's frontmatter hooks.*$/m,
    'c147873162c5f69ced24887130557a91dbf29fdf13369c40c5f30b8379ca96b9'), '.'],
  [checked(/: the post gate refuses an Agent .*?one of the two\./,
    '2c32f57fc03ab1f3a3da0d5fa24af41e6565261983187a80e8254ba6601105b0'), '. Never use team or message tools or any other workflow.'],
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
  [checked(/The reopened session starts without the gate,.*The gate refuses to resume a previous workflow\./,
    '2232337a274a9f7e642330521b5d593072946649e91faeb03fbc39ee2eab41bf'), 'Start a fresh review with `/ork:review-pr`. Never resume a previous workflow.'],
  ['After the user types `/ork:review-pr --done` or clears the conversation', 'In a separate session after the review'],
]);
edit('references/review-report-template.md', [[notice, warning]]);
edit('references/claude-code.md', [
  ['slash routing, YAML hook loaders, and', 'slash routing and'],
  [checked(/^YAML `hooks:` .*\nThey use .*run-hook\.mjs.*$/m,
    '858daf9f8b6ac9ef4d3cb8b4af3af708115f37780cc321d86401599361ea08d3'), warning]]);
edit('references/git-read-wrapper.md', [
  ["the skill's post gate denies every raw `git` call", 'never use raw `git`'],
  ['a key the gate does not list', 'an unlisted key'],
  [checked(/ The gate's repo config check .*$/m,
    '66ba3685c2bdea19ebf5b53bf71a1ff5ec15dc987bf01e4f16bfa2300bbbceaa'), ''],
  [checked(/The gate does not refuse .*?the wrapper overrides/,
    '4eb9f4b6772b37e7f3f5297ac5f36d6f6461fc39b597fac1c04e762a8db8ebdb'), 'The wrapper overrides'],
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
  [checked(/^.*used to run `gh` .*The post gate\n.*\n.*$/m,
    'f689597d39975c344873a25174ae6e7c482a1ae2033d6f40e3ced7a3a02e44b9'), 'Never run raw `gh`. Use the installed gh-read.mjs in one plain command to keep the operator’s login out of reads.'],
  [checked(/^## The gate[^]*?^## The clean launcher/m,
    'e71f379ad5e43a06f43b17c5a158851580865682b726bd089c7d870a399369c5'), '## The clean launcher\n\n' + clean + '\n'],
  [checked(/ The gate's refusal\nnames this script\./,
    '5639f62eaa6dea7df417d4e1e2d4d745d4cc1ac266abe4b691c67fd98dc8a987'), ''],
  [checked(/^- Claude Code registers a skill's hook[^]*?^  instead\. The gate .*$/m,
    '3d366e56e5ba025e5727f04aa64df2b974c0537412472f2032c0cc167021841d'), '- Do not rely on session credentials being isolated. The launcher cannot hide a keychain login.'],
  ['the gated main thread', 'the main thread'],
  ['the gated scripts', 'the read scripts'],
  ['The wrapper and the gate agree on plain words', 'Use plain words'],
  [checked(/^- The release bundle .*\n.*previous gate\.\n/m,
    'a12bfa214d1dfcfd02504a62df0242eb7833b377e24bd0ee827ac37e4ed0e59a'), ''],
  ['a real compaction after a release, and ', ''],
]);
edit('references/cross-model-refuter.md', [["which review-pr's gated Bash allowlist denies", 'which you must never run during review-pr']]);
for (const file of ['scripts/stage-input.mjs', 'workflows/review-fanout.js']) {
  edit(file, [['the gated main thread', 'the main thread']]);
}
edit('../../workflows/review-fanout.js', [['the gated main thread', 'the main thread']]);
edit('scripts/review-clean.sh', [[checked(/^# The post gate refuses .*$/m,
    'e1f4f44a28fa9476d394313478518739492ccd85384ad7b8845add94969b85b2'), '# Never review in a session that holds a gh credential because']]);
edit('scripts/post-review.mjs', [
  [checked(/ The skill's PreToolUse gate .*\n\/\/ also checks .*$/m,
    'e9a6414529000044126bd8a798ec48e6fe247d73b5a5b7b1362b08ab0e66e24c'), ' Check user consent and flags before invoking this script.'],
  ['the gate reads the first, so a second could differ', 'avoid conflicting values'],
  [checked(/; the gate checks the PR\n.*\n.*session project root\./,
    'b0fb147813db9ff7eda90376e695555403397ddb06408728f1cab03c58a1891d'), '. Verify the PR and project root before posting.'],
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
  setup: 'No hooks or guards are installed. The “lite” preset selects a smaller skill set. No preset enables guards.',
  doctor: 'No guard or redaction hooks run here. Report bundled hooks and hook analytics as not applicable. Examples for full ork do not describe this installation.',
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

// Keep edition-specific instructions alongside the package transformations.
const presetMatrix = "| Preset | Skills | Agents |\n|--------|--------|--------|\n| complete | all | all |\n| standard | all | none |\n| lite | eight essentials | none |\n| monorepo | all | all with workspace detection |\n\nThe lite preset selects skills. Every ork-lite preset omits hooks.";
edit('../setup/test-cases.json', [
  ['across 6 dimensions', 'across 5 dimensions'],
  ['Stack Coverage, Hook Protection, MCP Enhancement', 'Stack Coverage, MCP Enhancement'],
]);
edit('../setup/SKILL.md', [
  ["hooks-only/", ""],
  ["0-10, 6 dimensions", "0-10, 5 dimensions"],
  ["from 6 dimensions.", "from 5 dimensions."],
  ["for the log-level question and env var reference", "for operator settings only. Skip hook logging"],
  ["log-level setting and env var reference", "operator environment settings"],
  ["hook permissions, ", ""],
  ["and HTTP hooks", "and cleanup of legacy HTTP hooks"],
  [checked(/^\| Preset \|[^]*?(?=\n\nLoad preset details)/m,
    '71403e6c15eda091d043a2e773a2b8b08903602f1090c66a7803803b49306ec1'), presetMatrix],
]);
edit('../setup/references/presets.md', [
  [checked(/^Counts say[^]*?(?=^## Lite Preset Skills)/m,
    'eda2379f01095e61b929cf668b3c38a1c1dcf6330a590d263f97c4b0747109dd'), '## Preset Matrix\n\n' + presetMatrix + '\n\n'],
  ["Conventional commits with safety hooks", "Conventional commits"],
  [checked(/^  "hooks": .*\n/m,
    '9d47e6b50f9f409639c34dd3d3623f4ccbebf520451b95fe97563318a3dc2558'), ""],
  [checked(/^Values per preset[^]*?(?=^## Applying a Preset)/m,
    '1d811907b7c227a1140b4985bfeb673ea7c3cf5d9c106b355e19df3d4d012292'), "Use the matrix above for skills and agents. Leave commands enabled. Preserve unrelated settings and omit hook settings.\n\n"],
]);
edit('../setup/rules/preset-conflict-detection.md', [
  ["lite, hooks-only, monorepo", "lite, monorepo"],
]);
edit('../setup/references/configure/rules/validation-after-write.md', [
  ["'lite', 'hooks-only', 'monorepo'", "'lite', 'monorepo'"],
  ['"lite", "hooks-only", "monorepo"', '"lite", "monorepo"'],
]);
edit('../setup/references/configure/guide.md', [
  [checked(/^\| Preset \|[^]*?(?=Full preset definitions:)/m,
    '54704c7ed0d506645fb56571b5f797d9edf0ca47c8eb24f9515de3acad9f7a6c'), presetMatrix + '\n\n'],
  [checked(/^## Step 4: Configure Hooks[^]*?(?=^> \*\*Plugin permission settings)/m,
    '8e033199eaef6e3778667bd9039b1536a9f211e55b35b08e0cc0e7c1962fe16f'), "## Step 4: Review operator permissions\n\nork-lite provides no command guards, network filtering, secret masking or automatic handoff. Review the operator’s own settings separately. Never assume sensitive output will be hidden.\n\n"],
  ["use this skill's hook flow when the change must fire automatically every session", "any such automation must be configured separately by the operator"],
  [checked(/^  "hooks": .*\n/m,
    'd9d9fc9033072c5276b3b8c337b5675e4376f7cd558be90924ae6c0df3fd59e3'), ""],
]);
edit('../setup/references/configure/references/operator-scope-settings.md', [
  [checked(/^`src\/hooks\/src\/pretool\/bash\/network-egress-guard\.ts`[^]*?only control\.$/m,
    '07276020bb2eb2489138a2cca1512427a0f276705ca68797c27a0368240fb2da'), "ork-lite has no guard for running fetched content, `nc -e` or uploads. The settings above are the only control."],
]);
edit('../setup/references/configure-wizard.md', [
  [checked(/^This phase asks[^]*?(?=^\| `ENABLE_TOOL_SEARCH`)/m,
    '83d015e9e048e2aebb9f6008998e00fe2c3876e6e8b56a6fa56bef921bbd82a0'), "Skip hook logging in ork-lite. No log setting is needed. For other configuration, use `references/configure/guide.md`.\n\n## Operator environment settings\n\n| Env Var | Default | Values | Effect |\n|---------|---------|--------|--------|\n"],
]);
edit('../setup/references/readiness-scoring.md', [
  ["from 6 dimensions.", "from 5 dimensions. Divide the weighted sum by 0.8 to normalize the remaining weights. Hook protection is unavailable in ork-lite."],
  [checked(/^\| \*\*Hook Protection.*\n/m,
    '6b9b2c9d90ac0926e7289d7da6a2d43c03cb34909c9ef927d859eda0435cc29a'), ""],
  [checked(/^## Score Presentation[^]*?(?=^## Memory Integration)/m,
    'bace0e2efd674e0319b41edf408dcb506ab35f028b12b975dd7914d004e09e2f'), "## Score Presentation\n\nShow the five measured scores, the normalized total and the top improvement. Do not count or report active hooks.\n\n"],
]);
edit('../memory/SKILL.md', [
  ["Add a human note to the automatic session handoff", "Save a manual handoff note"],
  ["what the hooks write", "saving a manual note"],
]);
edit('../memory/references/verb-handoff.md', [
  [checked(/^A small session handoff[^]*?(?=^## Verb: resume)/m,
    '1aa55358151ed04ec7521e2f184dcd2a1cf4ab4a7d58a4c3317a1950acad595f'), "Use `/ork:memory handoff <note>` to write a note in `<git-dir>/ork-handoff.md` for this worktree. Run `/ork:memory resume` in the next session to check it. ork-lite does not save automatically or remind you at startup.\n\n"],
  ["The note survives the automatic rewrites.", "Updating a note can retain an earlier snapshot. Recheck it with `resume`."],
  ["The file carries the session id and a ready `resume:` line.", "Use Claude Code’s own session list to find the conversation."],
]);
edit('../memory/scripts/handoff.mjs', [
  ["../../../hooks/bin/handoff.mjs", "../../../shared/handoff.mjs"],
  [" (kept across automatic rewrites)", ""],
  ["written by hooks/bin/handoff.mjs (SessionEnd,\n * PreCompact, Stop).", "written manually by the note command."],
  ["the hook never calls gh", "the helper never calls gh"],
  ["The handoff hook script", "The handoff helper"],
]);
edit('../doctor/references/report-format.md', [
  ['"hooks": {"passed": true, "entries": 87, "bundles": 12, "source": "ork"}', '"hooks": {"applicable": false, "source": "ork-lite"}'],
]);
edit('../doctor/references/health-check-outputs.md', [
  ['- ork: <skills> skills, <agents> agents, <hooks> hook entries', '- ork-lite: <skills> skills, <agents> agents, no bundled hooks'],
  [checked(/^## Hook Health[^]*?(?=^## Memory System)/m,
    'c7761cc2e2f739d0fb906179dab1ff661f64a1922b09c0f074ac015cfea470ba'), '## Hook Health\n\nNot applicable to ork-lite. No bundled hooks run.\n\n'],
]);
edit('../doctor/test-cases.json', [
  ['agents validation, hook registration', 'agents validation and edition'],
  [checked(/^        "Validates hooks.json schema[^]*?formatted summary"$/m,
    '13fbcc2de1dc1396a419ed816fae9314613264c6a0c4c45620ce76b353814dcd'), '        "Reports hook health as not applicable for ork-lite"'],
  ['Checks that hook bundles exist as compiled files and are properly registered in hooks.json', 'Skips hook bundle checks for ork-lite'],
]);
edit('../doctor/SKILL.md', [
  ['4. **Hook Health** - Registration, bundles, async patterns', '4. **Hook Health** - Not applicable, ork-lite ships no hooks'],
  [checked(/^\| \*\*3\. Hooks\*\* .*$/m,
    '88686306789886f78dbcb0dd662663b7333f57ee5a4f5febdd0c568cdf2e7ef9'), '| **3. Hooks** | No bundled hooks in ork-lite. Skip these checks. | See `references/hook-validation.md` |'],
  [checked(/^> \*\*Analytics writer liveness[^]*?(?=^> \*\(Category numbering)/m,
    'fd9adb58393d442389ee4610a607b30added76ef4e2484f6fc1d932ee37d9f5c'), '> Hook analytics do not apply to ork-lite. Do not flag missing hook events as a failure.\n>\n'],
]);
edit('../doctor/references/hook-validation.md', [
  [checked(/^## What runs[^]*$/m,
    'b9c690a7898033280809b2f3e0643ca2038e3c0e5b564fe394d15d1de1f0e93e'), "## ork-lite\n\nNo lifecycle hooks, bundles or review posting hook ship with this edition. Report hook health as not applicable. Check separately installed hooks only when requested.\n"],
]);
edit('../doctor/references/settings-posture.md', [
  ["Hook coverage at HEAD", "Hook coverage in ork-lite"],
  [checked(/^\| 1 \| No credential-read .*\n\| 2 \| No .*$/m,
    'c6b33c98fc2a39ca18e647a6b02606e0278c48f1430cbe94351910216d847784'), "| 1 | No credential-read `permissions.deny` rules | Private files can be read | No masking or read protection from ork-lite |\n| 2 | No `sandbox` block | Check OS isolation and network limits | No network guard from ork-lite |"],
  ["Read tool IS hook-covered; deny rules add depth. Bash lane differs.", "No ork-lite hook masks credentials. Check operator deny rules."],
  ["would cut ork's own", "would cut full ork’s"],
]);
edit('../doctor/references/sandbox-posture.md', [
  [checked(/^This pairs with the runtime network-egress guard[^]*?See milestone #160\./m,
    '84b67862fa99830df9ef5dd2973682a722758c33a367f53ab62f9d4848bc5d60'), "ork-lite provides no network guard. Check the operator’s sandbox settings for filesystem and network limits."],
]);
edit('../doctor/rules/diagnostic-checks.md', [
  [checked(/^Verifies hooks are properly configured:[^]*?(?=^## 4\. Memory System)/m,
    '50f33a24eeb34acb17109eed2497d2833f542a8e28ab8dbf0fafd65cabc4cd77'), "Report ork-lite hooks as not applicable. Do not require hook bundles for this edition.\n\n"],
]);
edit('../security-patterns/SKILL.md', [
  ["OrchestKit's security guards are plugin hooks, so disabling the plugin turns them off.", 'ork-lite ships no security guards.'],
]);
edit('../commit/rules/_sections.md', [
  ['soft enforcement via hook', 'soft rule, no hook'],
]);
edit('../../shared/handoff.mjs', [
  ['(automatic, written by a hook, no model call)', '(written by the manual note command)'],
  [' * Automatic session handoff (operator pick 2026-12-09).', ' * Session handoff helper. ork-lite registers no event: only the memory skill calls it.'],
]);

// No text in ork-lite may say that a hook or guard does something for the user.
// "No hook blocks this" is fine. This is a net for ordinary wording, not proof.
// Release history describes Claude Code and ork.
const history = 'skills/doctor/references/version-compatibility.md';
// Pin the entire normalized line. A changed ending must be reviewed too.
// Each file can have several pins. Prefixes locate edits for diagnostics only.
const harmless = [
  // Claude Code notification support
  ['skills/brainstorm/references/claude-code.md', '> **Lighter alternative',
    '9d15dfdf895df9aaab28d691c49d932802b5def98a0b8b70e7aceba7e1b5fcb9'],
  // Glyph legend
  ['skills/glyph/rules/visual-style.md', '| 🚨 | hard block |',
    'c881540003339f543ac1387c33d0eb53677024b2afa4ba06a9295c1878ccebff'],
  // Telemetry inventory
  ['skills/analytics/references/telemetry-inspect/references/telemetry-inventory.md', 'Single source of truth listing every file',
    'a200778a34a210abb340d84692a160495950434c008b59e9aa2fc330e2868d71'],
  // Retired skill tracker
  ['skills/analytics/references/jq-queries.md', 'The coordination DB (',
    'df00855f8cfff1e61ff82bab265fb036ffaf6a5b0e72ebbdf5faa3b2a4cfbaf1'],
  // Refused verification command
  ['skills/verify/SKILL.md', 'Bash(command=f"bash',
    '1701a5002a001849f373bcedb1fbb9c9e6f45b1e2dba1c1267108aa962f70d8a'],
  // Verification evidence table
  ['skills/verify/references/verification-manifest.md', '| 🔴 **COULD-NOT-OBSERVE** |',
    'ac0fbb51b0c914212bb7119d1e313513c807ea4600275e9d21bc92e65c44dc0d'],
  // Documentation compile check
  ['skills/CONTRIBUTING-SKILLS.md', 'The mdx-compile guard',
    '7ce713c5a19230f8c2dec5578e2fe79e50ae1fec7b7f373eccf4b6ab0d6c6977'],
];
const adverb = String.raw`(?:(?:\w+ly|already|will|also|always|still|even|both|never|now|can|then|that|which)\s+)*`;
const claims = [
  new RegExp(String.raw`\b(?:hooks?|guards?)\b[\x60*)]*(?:\s+\([^)]*\))?\s+${adverb}(?:auto-?\w+|re-?injects?|injects?|blocks?|denies|deny|stops?|refuses?|rejects?|redacts?|masks?|emits?|saves?|restores?|detects?|handles?|enforces?|protects?|prevents?|warns?|writes?|catch(?:es)?|guards?(?!\s*=)|checks?|validates?|scans?|captures?|nudges?|issues?|prompts?)\b`, 'gi'),
  /\b(?:blocked|denied|stopped|refused|rejected|redacted|masked|saved|restored|detected|handled|enforced|protected|prevented|caught|guarded|checked|validated|scanned|captured|populated|injected|issued)\s+(?:\w+ly\s+)?(?:by|via|through)\s+(?:[\w`'’/.-]+\s+){0,4}(?:hooks?|guards?)\b/gi,
  /\b(?:secrets?|credentials?|tokens?)\s+(?:is|are|gets?)\s+(?:\w+ly\s+)?(?:masked|redacted|hidden)\b/gi,
  /(?<![\w-])(?!example-)[\w-]+-(?:guard|gate|consent|advisor)\.[cm]?[jt]s\b/gi,
];
const negated = /\bno\s+(?:(?!the\b|an?\b|this\b|that\b|our\b|your\b|its\b)[\w-]+\s+){0,3}$/i;
for (const item of readdirSync(lite, { recursive: true, withFileTypes: true })) {
  if (!item.isFile()) continue;
  const path = join(item.parentPath, item.name);
  const file = relative(lite, path).split(sep).join('/');
  if (file === history) continue;
  const bytes = readFileSync(path);
  if (bytes.includes(0)) continue; // binary
  let body = bytes.toString('utf8');
  // Join a sentence that wraps onto the next line, also inside comments.
  body = body.replace(/[ \t]*\r?\n[ \t]*(?:(?:\/\/|\*|#|>)[ \t]*)?(?=[a-z`(])/g, ' ');
  const lines = body.split('\n');
  const pins = harmless.filter(([path]) => path === file);
  if (pins.length) {
    const hashes = lines.map(line => createHash('sha256').update(line).digest('hex'));
    for (const [, prefix, digest] of pins) {
      const index = hashes.indexOf(digest);
      if (index !== -1 && index === hashes.lastIndexOf(digest)) {
        hashes.splice(index, 1);
        lines.splice(index, 1);
        continue;
      }
      const candidates = lines.flatMap((line, i) =>
        line.startsWith(prefix) || hashes[i] === digest ? [`${line}\nSHA256: ${hashes[i]}`] : []);
      const problem = `Stale harmless text for ${file} in build-claude-variants.mjs (pin ${digest}, prefix "${prefix}").`;
      if (!candidates.length) {
        throw new Error(`${problem} No matching line. Check whether the text moved or was deleted before updating the pin.`);
      }
      if (candidates.length > 1) {
        throw new Error(`${problem} Found ${candidates.length} matching lines. Check each for lite promises and resolve duplicates before updating the pin.\n${candidates.join('\n')}`);
      }
      throw new Error(`${problem} Read this line. If it still promises no hook or guard behavior in lite, replace ${digest} with the SHA256 below. Otherwise correct the lite text.\n${candidates[0]}`);
    }
  }
  for (const line of lines) {
    for (const match of claims.flatMap(claim => [...line.matchAll(claim)])) {
      if (negated.test(line.slice(0, match.index))) continue;
      throw new Error(`Unexpected hook claim in ork-lite ${file}: "${line.slice(Math.max(0, match.index - 40), match.index + 60).trim()}". ` +
        'Correct the source, or add a lite edit in build-claude-variants.mjs.');
    }
  }
}
