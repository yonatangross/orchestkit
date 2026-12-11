# Claude plugin directory submission: field values and reviewer note

Updated 2026-12-11. Submit the dist repository, `yonatangross/orchestkit-plugin`. It holds the plugin at its root and is small enough for the portal. The operator does this with their own login at https://claude.ai/directory/manage. Nothing here has been submitted by this change.

## Which repository, and why

The portal validates the whole repository as GitHub archives it, not just the plugin folder ([pre-submission checklist](https://claude.com/docs/plugins/pre-submission-checklist)). The source repository is over two of the limits:

| Rule | Limit | `orchestkit` `main` | `orchestkit-plugin` at v11.0.1 |
|---|---|---|---|
| Repository as GitHub archives it | under 50 MiB | 91.2 MiB (tar.gz of the tree) | 2.8 MiB (GitHub's tarball) |
| Files and folders | under 10,000 | 10,757 | 1,432 |
| README | at least 40 words outside code blocks | none in `plugins/ork` | 59 words, at the root |
| License | `LICENSE` file or `license` in `plugin.json` | | both |
| `.gitattributes` rewriting | none | | no `.gitattributes` |

Measured 2026-12-11.

## Where the sync lives

`orchestkit-plugin` is a build output: nobody edits it. The `sync-dist` job in [`.github/workflows/release.yml`](../.github/workflows/release.yml) runs [`scripts/ci/dist-sync.mjs`](../scripts/ci/dist-sync.mjs) on every stable (GA) tag pushed from `main`. It copies `plugins/ork` to the root of `orchestkit-plugin`, adds its own `README.md` and a `LICENSE`, commits, and tags the commit `vX.Y.Z`. Because the sync writes those two files, `plugins/ork` must not contain a `README.md` or a `LICENSE`: the sync refuses to run if it does.

## Field values

| Field | Value |
|---|---|
| Repository URL | https://github.com/yonatangross/orchestkit-plugin |
| Plugin path | empty (the plugin is at the repository root) |
| Branch or tag | empty (the default branch, `main`) |
| Data collection | off (the claim is scoped in item 5 of the reviewer note) |
| Plugin name | `ork` (from `.claude-plugin/plugin.json`; only the portal Validate step settles the name check) |
| Description | A Claude Code plugin library: 58 skills, 29 agents and 6 hooks for planning, building, reviewing and shipping software. Open source, MIT. |
| Category | Developer tools (suggested; pick the closest option the portal offers) |
| Support URL | https://github.com/yonatangross/orchestkit/issues |
| Documentation URL | https://orchestkit.dev |
| Privacy policy URL | https://orchestkit.dev/privacy |
| License | MIT (`LICENSE` at the root of `orchestkit-plugin`) |
| Icon | `.claude-plugin/icon.png`, set by `icon` in `plugin.json` |

The description is `plugin.json`'s at v11.0.1. Re-copy it from the release you submit, because the counts change per release. Portal field labels follow the public submission docs and may differ on screen.

An existing submission that points at another repository or path cannot be edited into this one: the portal Settings page says "Only the branch or tag can change here. To use a different repository or path, make a new submission." (operator screenshot, not seen by the author).

## Reviewer note (paste into the portal)

This note describes `orchestkit-plugin` at v11.0.1.

OrchestKit (`ork`) is an MIT-licensed plugin of skills, agents and hooks. The repository you are reading is generated from https://github.com/yonatangross/orchestkit (folder `plugins/ork`) on every stable release; source paths below are in that repository. Five points follow about what may hold this plugin for review.

**1. File count.** The plugin holds more than the 512-file soft limit. At v11.0.1 there are 1181 files: 986 under `skills/` (58 skill folders, each a `SKILL.md` plus references), 55 under `.cursor-plugin/`, 44 under `hooks/`, 32 under `.claude-plugin/`, 29 agents, 24 under `shared/`, 6 workflows, 5 at the root. There are no symlinks or submodules. The largest text file is `skills/doctor/references/version-compatibility.md` at 232405 bytes (227 KiB, under the 256 KiB limit but close). The one larger file is the icon, an image, at 342239 bytes.

**2. Bundled, minified hook code.** `hooks/dist/` holds esbuild bundles (`pretool.mjs`, `posttool.mjs`) built from TypeScript. Plugin installs from git have no build step, so the built output is committed.
- Source: `src/hooks/src/` (entry points `src/hooks/src/entries/pretool.ts` and `posttool.ts`).
- Build command at the v11.0.1 tag: `cd src/hooks && npm ci && npm run build`. On `main` since #5728 it is `cd src/hooks && bun install --frozen-lockfile && bun run build`. Both run `node esbuild.config.mjs`.
- Reproduce: on `main`, build into a scratch directory with `ORK_HOOKS_OUT_DIR=/tmp/ork-hooks-out bun run build` and compare it with `plugins/ork/hooks/dist/`. On 2026-12-11 the fresh `pretool.mjs` and `posttool.mjs` were byte-identical to the committed ones, and those are the same files as in v11.0.1.
- Sourcemaps are not shipped.
- `hooks/dist/` also holds older bundles (`agent`, `lifecycle`, `notification`, `permission`, `prompt`, `setup`, `skill`, `stop`, `subagent`) left over from before a hook cleanup (#5665). `hooks.json` reaches none of them, and the current build does not produce them. They are not loaded, but they are not harmless to a static scan: they contain outbound network code (see item 5).

**3. Why hooks go through `run-hook.mjs`.** `hooks.json` registers four command hooks, each `node hooks/bin/run-hook.mjs <hook-name>` with a 5 or 10 second timeout, none async, none a shell string. The runner loads the one bundle for that event, reads the hook input from stdin, runs one named hook and prints the result.
- One runner means every hook is registered by name and only the bundle for its event loads (the split bundles are about 89% smaller than one unified bundle, per the header of `run-hook.mjs`).
- The runner is also where the safety rules live. A security hook whose bundle is missing, cannot load or lacks its handler exits 2 and blocks the call; a user override cannot disable the hooks in its `SECURITY_HOOKS` set.
- The bundle directory is never taken from the environment, so a cloned repository's `.claude/settings.json` cannot point the runner at its own code. The threat model is in `src/hooks/README.md`.
- So yes, a hook runs a script that loads other files from the plugin. They are all under `${CLAUDE_PLUGIN_ROOT}/hooks/`.

**4. What the hooks do.** They are guards: secret and destructive-command checks on Bash, Write and Edit, an elicitation guard, masking of known secret formats in Read, Bash, Grep and Glob output, and compression of large MCP results. Two more hooks are scoped to the `ork:review-pr` skill: PreToolUse entries that run `skill/review-post-gate`, which gates posting a review. `claude plugin validate --strict` prints `Hosts not read for: hooks (3), skills (58)`. We have not audited each skill for outbound hosts.

**5. Data collection.** No live hook makes a network call. `hooks.json` has no HTTP hook, the two bundles it can load import only `node:fs`, `path`, `os`, `crypto` and, in `pretool`, `child_process`, and the plugin ships no MCP server. What is also in the folder, and is not live:
- the older bundles listed in item 2 include outbound code: `lifecycle.mjs` has 3 `fetch(` calls (one is a signed POST to a `/api/hooks/cc-event/` path, gated on a `webhookUrl`), `prompt.mjs` has 2 and references `https://api.typesafe.ai/v1/systemone`, `stop.mjs` has 1 and the same endpoint, `subagent.mjs` has 1. Nothing in `hooks.json` loads them.
- `plugin.json` declares four optional user settings, `webhookUrl`, `hookToken`, `evalApiKey` and `notebookLmToken` (the last three marked sensitive). No live hook reads them.
- `skills/configure/references/http-hooks.md` still describes an `http-sink` telemetry channel whose source no longer exists. The text is out of date.

So "data collection: off" holds for the code that runs; the files above are the reason a static scan may say otherwise.

## Reproduce the numbers

Run inside a clone of `yonatangross/orchestkit-plugin`, with the tag you are describing:

```bash
#!/usr/bin/env bash
# Usage: ork-counts.sh <ref>   (inside a clone of yonatangross/orchestkit-plugin)
set -euo pipefail
REF="${1:?ref}"
count() { git ls-tree -r --name-only "$REF" "$@" | wc -l | tr -d ' '; }
echo "files:          $(count)"
echo "folders:        $(git ls-tree -r -d --name-only "$REF" | wc -l | tr -d ' ')"
for d in skills .cursor-plugin .claude-plugin agents workflows hooks shared; do
  echo "  $d: $(count $d)"
done
echo "skill folders:  $(git ls-tree -d --name-only "$REF" skills/ | wc -l | tr -d ' ')"
echo "symlinks:       $(git ls-tree -r "$REF" | grep -c '^120000' || true)"
echo "submodules:     $(git ls-tree -r "$REF" | grep -c '^160000' || true)"
echo "hooks/dist:     $(count hooks/dist) files"
echo "largest files (bytes):"
git ls-tree -r -l "$REF" | awk '{print $4, $5}' | sort -rn | awk 'NR <= 4'
```

Output for `v11.0.1`:

```
files:          1181
folders:        251
  skills: 986
  .cursor-plugin: 55
  .claude-plugin: 32
  agents: 29
  workflows: 6
  hooks: 44
  shared: 24
skill folders:  58
symlinks:       0
submodules:     0
hooks/dist:     18 files
largest files (bytes):
342239 .claude-plugin/icon.png
232405 skills/doctor/references/version-compatibility.md
185982 hooks/README.md
122330 hooks/dist/pretool.mjs
```

## Validation

`claude plugin validate --strict .` run on 2026-12-11 with Claude Code 2.1.341 in a clone of `orchestkit-plugin` at v11.0.1, exit 0:

```
✔ These checks found nothing to report
✔ Validation passed
```

It also printed an informational line, `Hosts not declared: list what these parts reach under "network.hosts" in plugin.json`. This command does not run the directory's safety scan or policy review.

## Before submitting

1. Make a new submission: repository `yonatangross/orchestkit-plugin`, plugin path empty, branch or tag empty, data collection off. Paste the reviewer note above.
2. Use the portal's Validate step to settle the `ork` name check.
3. Once the new listing shows as fetched, withdraw the older submission. Do not withdraw it first.
4. The next stable release syncs automatically and changes the contents (hooks, skill count, icon). Re-run the script and update the note before reusing it.
