# Claude plugin directory submission: field values and reviewer note

Prepared 2026-12-10. Make a NEW submission. One already exists (submitted Jul 31, status "Needs changes"): the directory refused it before scanning, with more than 4999 files, because its plugin path is the repository root (9073 files). The portal Settings page says "Only the branch or tag can change here. To use a different repository or path, make a new submission." So the path cannot be edited on the old one. Submit a new one with plugin path `plugins/ork` (1103 files on `main`, `hooks/dist` present), and withdraw the Jul 31 one once the new one has been fetched. The operator does this with their own login at https://claude.ai/directory/manage. Nothing here has been submitted by this change. Portal field names are not verified except the Settings sentence above (from the operator's screenshot); the labels below follow the public submission docs and may differ on screen.

## Field values

| Field | Value |
|---|---|
| Repository URL | https://github.com/yonatangross/orchestkit |
| Plugin path | `plugins/ork` (this is why the old submission cannot be reused) |
| Tracked ref | leave empty, which tracks `main`, so the counts below for `main` apply (1103 files). A release tag is the alternative, but only a tag cut after this change merges carries the small icon |
| Data collection | off |
| Plugin name | `ork` (from `plugins/ork/.claude-plugin/plugin.json`; only the portal Validate step settles the name check) |
| Description | A Claude Code plugin library: 51 skills, 29 agents and 10 hooks for planning, building, reviewing and shipping software. Open source, MIT. |
| Category | Developer tools (suggested; pick the closest option the portal offers) |
| Support URL | https://github.com/yonatangross/orchestkit/issues |
| Documentation URL | https://orchestkit.dev |
| Privacy policy URL | https://orchestkit.dev/privacy |
| License | MIT (`LICENSE` at the repository root) |
| Icon | `plugins/ork/.claude-plugin/icon.png`, 512 x 512, 126 KiB |

The description is copied from `plugin.json` at the time of writing. Re-copy it from the tag you submit, because the counts change per release.

## Reviewer note (paste into the portal)

OrchestKit (`ork`) is an MIT-licensed plugin of skills, agents and hooks. Four things in it will trip an automatic held-for-review rule, and we state each so the reviewer does not have to find them.

**1. File count.** The plugin folder holds more than the 512-file soft limit, so a reviewer decides. Measured with `git ls-tree -r --name-only <ref> plugins/ork | wc -l`: 1103 on `main` (the path the new submission points at), 1179 at v11.0.1 and 1265 at v10.25.5. Almost all of it is plain text: 986 files under `skills/` (51 skills, each a `SKILL.md` plus references), 55 under `.cursor-plugin/`, 32 under `.claude-plugin/`, 29 agents, 6 workflows. There are no symlinks, submodules, LFS files or `.DS_Store` files. The largest file is `hooks/README.md` (about 186 KB), which is below the 256 KiB limit; the icon was above it and has been shrunk to 126 KiB.

**2. Bundled, minified hook code.** `plugins/ork/hooks/dist/` holds esbuild bundles (`pretool.mjs`, `posttool.mjs`) built from TypeScript. Plugin installs from git have no build step, so the built output is committed.
- Source: `src/hooks/src/` (entry points `src/hooks/src/entries/pretool.ts` and `posttool.ts`).
- Build command: `cd src/hooks && npm ci && npm run build` (runs `node esbuild.config.mjs`), then `scripts/build-plugins.sh` copies the result into `plugins/ork/hooks/dist/`. CI fails when the committed copy differs from a fresh build.
- Reproduce: build into a scratch directory with `ORK_HOOKS_OUT_DIR=/tmp/ork-hooks-out npm run build` and compare it with `plugins/ork/hooks/dist/`. Whether the two are byte-identical was not checked for this note.
- Sourcemaps are not shipped (`**/hooks/dist/*.map` is ignored).
- The tracked `dist/` also holds older bundles (`agent`, `lifecycle`, `notification`, `permission`, `prompt`, `setup`, `skill`, `stop`, `subagent`) left over from before the hook cut in #5665. `hooks.json` reaches none of them, and the current build does not produce them. They are dead files, not loaded code.

**3. Why hooks go through `run-hook.mjs`.** `hooks.json` registers eight command hooks, all as `node <script>` with a 2 to 10 second timeout, none async, none a shell string. Four call `hooks/bin/handoff.mjs`, a standalone script. Four call `hooks/bin/run-hook.mjs <hook-name>`, which loads the one bundle for that event, reads the hook input from stdin, runs one named hook and prints the result.
- One runner means every hook is registered by name and only the bundle for its event loads (the split bundles are about 89% smaller than one unified bundle, per the header of `run-hook.mjs`).
- The runner is also where the safety rules live. A security hook whose bundle is missing, cannot load or lacks its handler exits 2 and blocks the call; a user override cannot disable the hooks in its `SECURITY_HOOKS` set.
- The bundle directory is never taken from the environment, so a cloned repository's `.claude/settings.json` cannot point the runner at its own code. The threat model is in `src/hooks/README.md`.
- So yes, a hook runs a script that loads other files from the plugin folder. They are the files listed above, all under `${CLAUDE_PLUGIN_ROOT}/hooks/`.

**4. What the hooks do.** They are guards, not features: secret and destructive-command checks on Bash, Write and Edit, an elicitation guard, output redaction for MCP and read tools, and a session handoff note written to the git directory (no network, no model call, opt out with `ORK_HANDOFF=0`). Two skill-scoped hooks come from `ork:review-pr` (a post gate). `claude plugin validate --strict` prints that no `network.hosts` are declared for hooks (7) and skills (51); we have not audited each skill for outbound hosts.

**Which ref:** the tracked ref decides which hooks ship. v11.0.1 predates the handoff hooks, which are on `main`; the hook counts above describe `main`.

## Validation

`claude plugin validate --strict plugins/ork` run on 2026-12-10 with Claude Code 2.1.341, from this branch (main plus the icon change), exit 0:

```
✔ These checks found nothing to report
✔ Validation passed
```

The run also printed an informational line, `Hosts not declared: list what these parts reach under "network.hosts" in plugin.json`, for hooks (7) and skills (51). It did not fail the run. Full output: 119 lines, kept outside the repository.

This command does not run the directory's safety scan or policy review. Re-run it against the tag you submit.

## Before submitting

1. Make a new submission: repository `yonatangross/orchestkit`, plugin path `plugins/ork`, tracked ref empty (`main`), data collection off. Paste the reviewer note above.
2. Use the portal's Validate step to settle the `ork` name check.
3. When the new submission shows as fetched, withdraw the Jul 31 submission. Do not withdraw it first: it is the only listing record until then.
4. If you track a tag instead of `main`, re-measure at it: `git ls-tree -r --name-only <tag> plugins/ork | wc -l`, `claude plugin validate --strict plugins/ork`, and the icon size (`git cat-file -s <tag>:plugins/ork/.claude-plugin/icon.png`). A tag cut before this change has the old 342 KiB icon.
