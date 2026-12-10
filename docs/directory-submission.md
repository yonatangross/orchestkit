# Claude plugin directory submission: field values and reviewer note

Prepared 2026-12-10 against `main` at `402fe6d9ac`. Make a NEW submission with plugin path `plugins/ork`: the portal Settings page says "Only the branch or tag can change here. To use a different repository or path, make a new submission." (operator screenshot, not seen by the author). The earlier submission used the repository root as its path and was refused before scanning for having more than 4999 files, so it cannot be fixed in place. Withdraw it once the new one has been fetched. The operator does this with their own login at https://claude.ai/directory/manage. Nothing here has been submitted by this change. Portal field labels below follow the public submission docs and may differ on screen.

## Field values

| Field | Value |
|---|---|
| Repository URL | https://github.com/yonatangross/orchestkit |
| Plugin path | `plugins/ork` (this is why the old submission cannot be reused) |
| Tracked ref | leave empty, which tracks `main`, so every number below is for `main`. Do not use v11.0.1: it carries the old 342 KiB icon and predates the handoff hooks. A later tag is fine once it is cut after this change merges |
| Data collection | off (the claim is scoped in item 5 of the reviewer note) |
| Plugin name | `ork` (from `plugins/ork/.claude-plugin/plugin.json`; only the portal Validate step settles the name check) |
| Description | A Claude Code plugin library: 51 skills, 29 agents and 10 hooks for planning, building, reviewing and shipping software. Open source, MIT. |
| Category | Developer tools (suggested; pick the closest option the portal offers) |
| Support URL | https://github.com/yonatangross/orchestkit/issues |
| Documentation URL | https://orchestkit.dev |
| Privacy policy URL | https://orchestkit.dev/privacy |
| License | MIT (`LICENSE` at the repository root) |
| Icon | `plugins/ork/.claude-plugin/icon.png`, 512 x 512, 126 KiB |

The description is copied from `plugin.json` at the time of writing. Re-copy it from the ref you submit, because the counts change per release.

## Reviewer note (paste into the portal)

OrchestKit (`ork`) is an MIT-licensed plugin of skills, agents and hooks. Four things in it will trip an automatic held-for-review rule, and we state each so the reviewer does not have to find them.

**1. File count.** The plugin folder holds more than the 512-file soft limit, so a reviewer decides. At `main` (`402fe6d9ac`) there are 1103 files under `plugins/ork`: 908 under `skills/` (51 skill folders, each a `SKILL.md` plus references), 56 under `.cursor-plugin/`, 45 under `hooks/`, 32 under `.claude-plugin/`, 29 agents, 24 under `shared/`, 6 workflows. There are no symlinks or submodules. After the icon change, the largest file is `skills/doctor/references/version-compatibility.md` at 232405 bytes (227 KiB, under the 256 KiB limit but close), then `hooks/README.md` at 187891 bytes. Every number in this note comes from the script in "Reproduce the numbers" below, run at that ref. For comparison the same script gives 1179 files at v11.0.1 and 1265 at v10.25.5.

**2. Bundled, minified hook code.** `plugins/ork/hooks/dist/` holds esbuild bundles (`pretool.mjs`, `posttool.mjs`) built from TypeScript. Plugin installs from git have no build step, so the built output is committed.
- Source: `src/hooks/src/` (entry points `src/hooks/src/entries/pretool.ts` and `posttool.ts`).
- Build command: `cd src/hooks && npm ci && npm run build` (runs `node esbuild.config.mjs`), then `scripts/build-plugins.sh` copies the result into `plugins/ork/hooks/dist/`. On the release PR, CI requires the committed bundles to equal a fresh build. Between releases `main`'s bundles can lag the source by design (feature PRs may not touch `dist/`, #3578).
- Reproduce: build into a scratch directory with `ORK_HOOKS_OUT_DIR=/tmp/ork-hooks-out npm run build` and compare it with `plugins/ork/hooks/dist/`. A review run on 2026-12-10 (head `e0af16df38`, which changes no hook source) found `pretool.mjs`, `posttool.mjs` and `bundle-stats.json` byte-identical to a fresh build; the author did not repeat it.
- Sourcemaps are not shipped (`**/hooks/dist/*.map` is ignored).
- The tracked `dist/` also holds older bundles (`agent`, `lifecycle`, `notification`, `permission`, `prompt`, `setup`, `skill`, `stop`, `subagent`) left over from before the hook cut in #5665. `hooks.json` reaches none of them, and the current build does not produce them. They are not loaded, but they are not harmless to a static scan: they contain outbound network code (see item 5). Deleting them is a release-owned change (a feature PR may not touch `dist/`) and also needs edits to `scripts/build-plugins.sh` (line 197 reads `lifecycle.mjs` on its no-`node_modules` path) and two scripts that read `prompt.mjs` (`scripts/eval/route-check.mjs`, `scripts/eval/jev-route-score.mjs`). No issue tracks it yet.

**3. Why hooks go through `run-hook.mjs`.** `hooks.json` registers eight command hooks, all as `node <script>` with a 2 to 10 second timeout, none async, none a shell string. Four call `hooks/bin/handoff.mjs`, a standalone script. Four call `hooks/bin/run-hook.mjs <hook-name>`, which loads the one bundle for that event, reads the hook input from stdin, runs one named hook and prints the result.
- One runner means every hook is registered by name and only the bundle for its event loads (the split bundles are about 89% smaller than one unified bundle, per the header of `run-hook.mjs`).
- The runner is also where the safety rules live. A security hook whose bundle is missing, cannot load or lacks its handler exits 2 and blocks the call; a user override cannot disable the hooks in its `SECURITY_HOOKS` set.
- The bundle directory is never taken from the environment, so a cloned repository's `.claude/settings.json` cannot point the runner at its own code. The threat model is in `src/hooks/README.md`.
- So yes, a hook runs a script that loads other files from the plugin folder. They are the files listed above, all under `${CLAUDE_PLUGIN_ROOT}/hooks/`.

**4. What the hooks do.** They are guards, not features: secret and destructive-command checks on Bash, Write and Edit, an elicitation guard, output redaction for MCP and read tools, and a session handoff note written to the git directory (no network, no model call, opt out with `ORK_HANDOFF=0`). Two skill-scoped hooks come from `ork:review-pr`: two PreToolUse entries that run `skill/review-post-gate`, which gates posting a review. `claude plugin validate --strict` prints `Hosts not read for: hooks (7), skills (51)`; the 7 counts the hook entries it parsed (8 command hooks in `hooks.json` plus 2 skill-scoped, which the validator groups differently; not reconciled further). We have not audited each skill for outbound hosts.

**5. Data collection.** What is true at `main`: no live hook makes a network call. `hooks.json` has 8 command hooks and no HTTP hook; the two bundles it can load (`pretool.mjs`, `posttool.mjs`) import only `node:fs`, `path`, `os`, `crypto` and, in `pretool`, `child_process` (used for `git`); the plugin ships no MCP server. What is also in the folder, and is not live:
- the nine stale bundles listed in item 2 include outbound code: `lifecycle.mjs` has 3 `fetch(` calls (one is a signed POST to a `/api/hooks/cc-event/` path, gated on a `webhookUrl`), `prompt.mjs` has 2 and references `https://api.typesafe.ai/v1/systemone`, `stop.mjs` has 1 and the same endpoint, `subagent.mjs` has 1. Nothing in `hooks.json` loads them.
- `plugin.json` declares four optional user settings, `webhookUrl`, `hookToken`, `evalApiKey` and `notebookLmToken` (the last three marked sensitive). No live hook reads them; only skills text (`setup`, `configure`) and the stale bundles mention them.
- `skills/configure/references/http-hooks.md` still describes an `http-sink` telemetry channel whose source (`src/hooks/src/lib/http-sink.ts`) no longer exists on `main`. The text is out of date.

So "data collection: off" holds for the code that runs; the stale files above are the reason a static scan may say otherwise. Cleaning them up is a follow-up, not part of this change.

**Which ref:** the tracked ref decides which hooks ship. v11.0.1 predates the handoff hooks, which are on `main`; the hook counts above describe `main`.

## Reproduce the numbers

Run inside a clone of `yonatangross/orchestkit`. Every count in the reviewer note comes from this script at `origin/main` (`402fe6d9ac` when written):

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
git ls-tree -r -l "$REF" $P | awk '{print $4, $5}' | sort -rn | head -3
```

Output at `main` before the icon change: total 1103; skills 908; `.cursor-plugin` 56; `.claude-plugin` 32; agents 29; workflows 6; hooks 45; shared 24; 51 skill folders; 0 symlinks; 0 submodules; 18 files in `hooks/dist`; largest files icon 342239, `version-compatibility.md` 232405, `hooks/README.md` 187891. Run it after this change merges and the icon line drops out.

## Validation

`claude plugin validate --strict plugins/ork` run on 2026-12-10 with Claude Code 2.1.341, from this branch (`main` plus the icon change and this doc), exit 0:

```
✔ These checks found nothing to report
✔ Validation passed
```

The run also printed an informational line, `Hosts not declared: list what these parts reach under "network.hosts" in plugin.json`, for hooks (7) and skills (51). It did not fail the run. Full output: 119 lines, kept outside the repository.

This command does not run the directory's safety scan or policy review. Re-run it against the ref you submit.

## Before submitting

1. Make a new submission: repository `yonatangross/orchestkit`, plugin path `plugins/ork`, tracked ref empty (`main`), data collection off. Paste the reviewer note above.
2. Use the portal's Validate step to settle the `ork` name check.
3. When the new submission shows as fetched, withdraw the Jul 31 submission. Do not withdraw it first: it is the only listing record until then.
4. Do not submit v11.0.1. If you track a later tag instead of `main`, re-measure at it with the script above, `claude plugin validate --strict plugins/ork` and the icon size (`git cat-file -s <tag>:plugins/ork/.claude-plugin/icon.png`). A tag cut before this change has the old 342 KiB icon.
