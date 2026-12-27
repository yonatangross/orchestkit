// Derive the Claude packages after ork is assembled. Each git-subdir install
// must stand alone, with no symlinks or references into a sibling package.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

const lite = packageDir('ork-lite', ['LICENSE', '.claude-plugin/icon.png', 'skills', 'agents', 'shared', 'workflows']);
const { userConfig, ...skills } = original;
write(lite, manifest, { ...skills, description: 'OrchestKit skills and agents without hooks or command guards.' });

// review-pr registers its own hook in frontmatter, outside hooks/hooks.json.
const review = join(lite, 'skills/review-pr/SKILL.md');
const text = readFileSync(review, 'utf8');
const block = /^hooks:\n(?:[ \t]+.*\n)+/m;
if (!block.exec(text)?.[0].includes('skill/review-post-gate')) {
  throw new Error('Review hook layout changed. Check the lite build.');
}

// A lite review must not tell the user that a posting gate is active.
const warning = 'ork-lite runs reviews without a posting gate. Follow the read-only review rules. Posting still requires explicit consent in the current turn.';
for (const file of ['SKILL.md', 'references/review-report-template.md', 'references/git-read-wrapper.md', 'references/gh-read-wrapper.md']) {
  const path = join(lite, 'skills/review-pr', file);
  const body = readFileSync(path, 'utf8')
    .replace(/^The review gate is on until .*$/gm, warning)
    .replace(/^A report or a refused start leaves the gate on\..*?Posting requires/m, 'Posting requires');
  writeFileSync(path, file === 'SKILL.md' ? body
    .replace(block, '')
    .replace(/^\*\*Handle .*$/m, '**Finish a review.** If asked to release the gate, explain that ork-lite has no review gate and stop.')
    .replace(/^\*\*Change for logged-in users\.\*\*.*$/m, 'Use a clean session for reviews.')
    .replace(/^A nonempty gh token variable .*?Supply/m, 'Supply')
    .replace(/^\*\*What the post gate guards\.\*\*[^]*?^Anything else is refused,.*$/m, warning)
    .replace(/^The skill.s .*hook enforces this in code\..*$/m, warning) : body);
}

// Use the split package layout from #5953, but keep the existing handlers,
// matchers and failure policy. The review gate is scoped to ork's skill.
const guards = packageDir('ork-guards', ['LICENSE', '.claude-plugin/icon.png', 'hooks/bin', 'hooks/dist', 'hooks/package.json']);
const { name, author, version, license, homepage, repository, icon } = original;
write(guards, manifest, {
  name: name + '-guards', version, author, license, homepage, repository, icon, userConfig,
  description: 'Command, skill shell, elicitation and output checks for ork-lite.',
});
const { PreToolUse, PreSkillShellCommand, Elicitation, PostToolUse } = read('hooks/hooks.json').hooks;
write(guards, 'hooks/hooks.json', {
  description: 'OrchestKit global guards without session handoff or the skill-scoped review gate.',
  hooks: { PreToolUse, PreSkillShellCommand, Elicitation, PostToolUse },
});

// The manual memory commands import the handoff parser and writer. Keep
// that module available without registering any lifecycle event.
cpSync(join(source, 'hooks/bin/handoff.mjs'), join(lite, 'shared/handoff.mjs'));
const memory = join(lite, 'skills/memory/scripts/handoff.mjs');
writeFileSync(memory, readFileSync(memory, 'utf8')
  .replace('../../../hooks/bin/handoff.mjs', '../../../shared/handoff.mjs'));
