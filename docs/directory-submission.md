# Claude plugin directory submission: field values and reviewer note

Updated 2026-12-11. The directory follows a branch named `directory` that holds only `plugins/ork`. Plugin path stays `plugins/ork`; branch or tag is `directory`. If a submission already tracks this repository with plugin path `plugins/ork`, change its branch in the portal Settings page. Otherwise make a new submission: the Settings page says "Only the branch or tag can change here. To use a different repository or path, make a new submission." (operator screenshot, not seen by the author). The earlier root-path submission cannot be fixed in place; withdraw it once the new one has been fetched. The operator does this with their own login at https://claude.ai/directory/manage. Portal field labels below follow the public submission docs and may differ on screen.

## Why a plugin-only branch

The portal validates the whole repository as GitHub archives it, not just the plugin folder. From the [pre-submission checklist](https://claude.com/docs/plugins/pre-submission-checklist):

| Rule | Limit | `main` on 2026-12-11 | plugin-only tree |
|---|---|---|---|
| Repository as GitHub archives it | under 50 MiB | 91.2 MiB | 2.6 MiB |
| Unpacked | under 256 MiB | 137.8 MiB | 7.4 MiB |
| Files and folders | under 10,000 | 10,757 | 1,329 |
| Every file in the plugin folder | under 5 MiB | | yes |
| README in the plugin folder | at least 40 words outside code blocks | none | 155 words |
| `.gitattributes` | no `export-ignore`, `export-subst` or `filter` | | none in the tree |

`main` fails on size, entry count and the missing plugin README.

The workflow `.github/workflows/directory-branch.yml` runs on every published stable release (and by hand, with a `ref` input). It takes `plugins/ork` from that ref, runs `scripts/directory/check-directory-tree.sh`, and pushes one commit to `directory`, only when the content changed and never forced. It builds from the release tag because `hooks/dist` on `main` can lag the source between releases (#3578). The first release that can pass the check is the first one cut after the plugin README landed: v11.0.1 has none.

## Field values

| Field | Value |
|---|---|
| Repository URL | https://github.com/yonatangross/orchestkit |
| Plugin path | `plugins/ork` |
| Branch or tag | `directory` |
| Data collection | off (the claim is scoped in item 5 of the reviewer note) |
| Plugin name | `ork` (from `plugins/ork/.claude-plugin/plugin.json`; only the portal Validate step settles the name check) |
| Description | A Claude Code plugin library: 51 skills, 29 agents and 10 hooks for planning, building, reviewing and shipping software. Open source, MIT. |
| Category | Developer tools (suggested; pick the closest option the portal offers) |
| Support URL | https://github.com/yonatangross/orchestkit/issues |
| Documentation URL | https://orchestkit.dev |
| Privacy policy URL | https://orchestkit.dev/privacy |
| License | MIT (`license` in `plugin.json`; the `directory` branch has no `LICENSE` file, which the checklist allows) |
| Icon | `plugins/ork/.claude-plugin/icon.png`, 512 x 512, 126 KiB |

The description is copied from `plugin.json` at the time of writing. Re-copy it from the release the `directory` branch was built from, because the counts change per release.

## Reviewer note (paste into the portal)

OrchestKit (`ork`) is an MIT-licensed plugin of skills, agents and hooks. Five points follow about what may hold it for review, so the reviewer does not have to find them.

**1. File count.** The plugin folder holds more than the 512-file soft limit, so a reviewer decides. The `directory` branch contains `plugins/ork` and nothing else. With the plugin README added it has 1104 files: 908 under `skills/` (51 skill folders, each a `SKILL.md` plus references), 56 under `.cursor-plugin/`, 45 under `hooks/`, 32 under `.claude-plugin/`, 29 agents, 24 under `shared/`, 6 workflows. The largest files are `skills/doctor/references/version-compatibility.md` at 232405 bytes (227 KiB, under the 256 KiB limit but close) and `hooks/README.md` at 187891 bytes. There are no symlinks or submodules, and no file over 256 KiB. Every number in this note comes from the script in "Reproduce the numbers" below.

**2. Bundled, minified hook code.** `plugins/ork/hooks/dist/` holds esbuild bundles (`pretool.mjs`, `posttool.mjs`) built from TypeScript. Plugin installs from git have no build step, so the built output is committed.
- Source: `src/hooks/src/` (entry points `src/hooks/src/entries/pretool.ts` and `posttool.ts`).
- Build command: `cd src/hooks && bun install --frozen-lockfile && bun run build` (runs `node esbuild.config.mjs`), then `scripts/build-plugins.sh` copies the result into `plugins/ork/hooks/dist/`. On the release PR, CI requires the committed bundles to equal a fresh build. Between releases `main`'s bundles can lag the source by design (feature PRs may not touch `dist/`, #3578).
- Reproduce: build into a scratch directory with `ORK_HOOKS_OUT_DIR=/tmp/ork-hooks-out bun run build` and compare it with `plugins/ork/hooks/dist/`. On 2026-12-11, `pretool.mjs` and `posttool.mjs` were byte-identical to the committed copies.
- Sourcemaps are not shipped (`**/hooks/dist/*.map` is ignored).
- The tracked `dist/` also holds older bundles (`agent`, `lifecycle`, `notification`, `permission`, `prompt`, `setup`, `skill`, `stop`, `subagent`) left over from before the hook cut in #5665. `hooks.json` reaches none of them, and the current build does not produce them. They are not loaded, but they are not harmless to a static scan: they contain outbound network code (see item 5). Deleting them is a release-owned change (a feature PR may not touch `dist/`) and also needs edits to `scripts/build-plugins.sh` (line 197 reads `lifecycle.mjs` on its no-`node_modules` path) and two scripts that read `prompt.mjs` (`scripts/eval/route-check.mjs`, `scripts/eval/jev-route-score.mjs`). No issue tracks it yet.

**3. Why hooks go through `run-hook.mjs`.** `hooks.json` registers eight command hooks, all as `node <script>` with a 2 to 10 second timeout, none async, none a shell string. Four call `hooks/bin/handoff.mjs`, a standalone script. Four call `hooks/bin/run-hook.mjs <hook-name>`, which loads the one bundle for that event, reads the hook input from stdin, runs one named hook and prints the result.
- One runner means every hook is registered by name and only the bundle for its event loads (the split bundles are about 89% smaller than one unified bundle, per the header of `run-hook.mjs`).
- The runner is also where the safety rules live. A security hook whose bundle is missing, cannot load or lacks its handler exits 2 and blocks the call; a user override cannot disable the hooks in its `SECURITY_HOOKS` set.
- The bundle directory is never taken from the environment, so a cloned repository's `.claude/settings.json` cannot point the runner at its own code. The threat model is in `src/hooks/README.md`.
- So yes, a hook runs a script that loads other files from the plugin folder. They are the files listed above, all under `${CLAUDE_PLUGIN_ROOT}/hooks/`.

**4. What the hooks do.** They are guards, not features: secret and destructive-command checks on Bash, Write and Edit, an elicitation guard, masking of known secret formats in Read, Bash, Grep and Glob output, compression of large MCP results, and a session handoff note written to the git directory (no network, no model call, opt out with `ORK_HANDOFF=0`). Two skill-scoped hooks come from `ork:review-pr`: two PreToolUse entries that run `skill/review-post-gate`, which gates posting a review. `claude plugin validate --strict` prints `Hosts not read for: hooks (7), skills (51)`; the 7 counts the hook entries it parsed (8 command hooks in `hooks.json` plus 2 skill-scoped, which the validator groups differently; not reconciled further). We have not audited each skill for outbound hosts.

**5. Data collection.** What is true of the plugin folder: no live hook makes a network call. `hooks.json` has 8 command hooks and no HTTP hook; the two bundles it can load (`pretool.mjs`, `posttool.mjs`) import only `node:fs`, `path`, `os`, `crypto` and, in `pretool`, `child_process` (used for `git`); the plugin ships no MCP server. What is also in the folder, and is not live:
- the nine stale bundles listed in item 2 include outbound code: `lifecycle.mjs` has 3 `fetch(` calls (one is a signed POST to a `/api/hooks/cc-event/` path, gated on a `webhookUrl`), `prompt.mjs` has 2 and references `https://api.typesafe.ai/v1/systemone`, `stop.mjs` has 1 and the same endpoint, `subagent.mjs` has 1. Nothing in `hooks.json` loads them.
- `plugin.json` declares four optional user settings, `webhookUrl`, `hookToken`, `evalApiKey` and `notebookLmToken` (the last three marked sensitive). No live hook reads them; only skills text (`setup`, `configure`) and the stale bundles mention them.
- `skills/configure/references/http-hooks.md` still describes an `http-sink` telemetry channel whose source (`src/hooks/src/lib/http-sink.ts`) no longer exists in the source repository. The text is out of date.

So "data collection: off" holds for the code that runs; the stale files above are the reason a static scan may say otherwise. Cleaning them up is a follow-up, not part of this change.

**Which ref:** the listing follows `directory`, which the workflow builds from a stable release tag, so it ships that release's hooks and skills.

## Reproduce the numbers

Run inside a clone of `yonatangross/orchestkit`, with the ref you are describing (`origin/directory` once it exists). `scripts/directory/check-directory-tree.sh <dir-or-ref>` prints the archive, unpacked size, entry count and README words for a plugin-only tree; this script gives the file counts:

```bash
#!/usr/bin/env bash
# Usage: ork-counts.sh <ref>
set -euo pipefail
REF="${1:?ref}"
P=plugins/ork
echo "ref:            $REF ($(git rev-parse --short=10 "$REF"))"
echo "total files:    $(git ls-tree -r --name-only "$REF" $P | wc -l | tr -d ' ')"
for d in skills .cursor-plugin .claude-plugin agents workflows hooks shared; do
  echo "  $d: $(git ls-tree -r --name-only "$REF" $P/$d | wc -l | tr -d ' ')"
done
echo "skill folders:  $(git ls-tree -d --name-only "$REF" $P/skills/ | wc -l | tr -d ' ')"
echo "symlinks:       $(git ls-tree -r "$REF" $P | grep -c '^120000' || true)"
echo "submodules:     $(git ls-tree -r "$REF" $P | grep -c '^160000' || true)"
echo "hooks/dist:     $(git ls-tree -r --name-only "$REF" $P/hooks/dist | wc -l | tr -d ' ') files"
echo "largest files (bytes):"
git ls-tree -r -l "$REF" $P | awk '{print $4, $5}' | sort -rn | awk 'NR <= 3'
```

Output on 2026-12-11 for the tree that this change produces:

```
total files:    1104
  skills: 908
  .cursor-plugin: 56
  .claude-plugin: 32
  agents: 29
  workflows: 6
  hooks: 45
  shared: 24
skill folders:  51
symlinks:       0
submodules:     0
hooks/dist:     18 files
largest files (bytes):
232405 plugins/ork/skills/doctor/references/version-compatibility.md
187891 plugins/ork/hooks/README.md
129021 plugins/ork/.claude-plugin/icon.png
```

## Validation

`claude plugin validate --strict plugins/ork` run on 2026-12-11 with Claude Code 2.1.341, exit 0:

```
✔ These checks found nothing to report
✔ Validation passed
```

The run also printed an informational line, `Hosts not declared: list what these parts reach under "network.hosts" in plugin.json`, for hooks (7) and skills (51). It did not fail the run. Full output: 119 lines, kept outside the repository.

This command does not run the directory's safety scan or policy review. Re-run it against the release you publish.

## Before submitting

1. Wait for a release cut after the plugin README landed, then confirm the `directory` workflow ran green (or dispatch it).
2. Set the listing to plugin path `plugins/ork`, branch or tag `directory`, data collection off. Paste the reviewer note above.
3. Use the portal's Validate step to settle the `ork` name check.
4. Once the new listing shows as fetched, withdraw the old root-path submission. Do not withdraw it first.
5. Re-measure when the reviewer note is reused for a later release: counts and bundles change.
