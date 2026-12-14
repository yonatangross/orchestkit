# git-read.mjs: how review-pr runs git (#5015)

While `/ork:review-pr` runs, the skill's post gate denies every raw `git` call. A git read runs only as:

```bash
node ${CLAUDE_SKILL_DIR}/scripts/git-read.mjs <verb> [flags] [revisions] [-- paths]
```

The wrapper exists because a list of refused config keys never closes the class: a key the gate does not list, or one set in global or system config, still names a program git runs during a read (#4701, #5013). The wrapper turns the scopes off and overrides the keys instead of listing them. The gate's repo config check (`gitConfigPrograms`) stays as a second layer.

Docs read: git 2.55.0, `git(1)` ENVIRONMENT VARIABLES, `git-config(1)` ENVIRONMENT, FILES, Includes and the key list, `gitattributes(5)`, `githooks(5)` post-index-change.

## 1. Environment and overrides

| What | Setting | Why |
|---|---|---|
| Caller environment | built from nothing, not copied | Every `GIT_*` variable that names a program or a repo (`GIT_EXTERNAL_DIFF`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `GIT_EXEC_PATH`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_TEMPLATE_DIR`, `GIT_TRACE*`, `GIT_ATTR_SOURCE`) and `PAGER`, `EDITOR`, `VISUAL`, `XDG_CONFIG_HOME` is gone. An allowlist of variables, not a denylist: `git(1)` ENVIRONMENT VARIABLES lists dozens. |
| Kept | `PATH` (git's dir, `/usr/bin`, `/bin`), an absolute `HOME`, `TMPDIR`, `TZ`, `LC_ALL=C` | `HOME` resolves a `~` in the repo's own `include.path`; `TMPDIR` is where git writes diff temp files. None names a program. |
| Global config | `GIT_CONFIG_GLOBAL=/dev/null` | `git(1)`: "neither `$HOME/.gitconfig` nor `$XDG_CONFIG_HOME/git/config` will be read. Can be set to `/dev/null`". |
| System config | `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_SYSTEM=/dev/null` | `git(1)` and `git-config(1)` ENVIRONMENT. |
| Injected config | the caller's `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>` and `GIT_CONFIG_PARAMETERS` are dropped with the rest | `git-config(1)` ENVIRONMENT: these pairs override config files. The wrapper sets its own pairs. |
| Overrides | passed as `GIT_CONFIG_KEY_<n>` pairs, so a key whose subsection holds `=` still works | `git-config(1)` ENVIRONMENT: pairs "override values in configuration files". |
| `core.fsmonitor=false` | fsmonitor hook or daemon on every index refresh | `git-config(1)` core.fsmonitor. |
| `core.hooksPath=/dev/null` | no hook dir, so the `post-index-change` hook a worktree `git diff` fires (measured on #5013) has nowhere to live | `githooks(5)` post-index-change. The gate does not refuse the key in repo config (husky repos), the wrapper overrides it for its own call only. |
| `hook.<event>.enabled=false` for every event, `hook.<name>.enabled=false` for every config hook | git 2.5x runs `hook.<name>.command` for its `hook.<name>.event` whatever `core.hooksPath` says | `git-config(1)` hook.*. An older git ignores the keys and has no config hooks. |
| `core.pager=cat`, `GIT_PAGER=cat`, `PAGER=cat`, `--no-pager` | `core.pager` and `pager.<cmd>` | `git(1)` GIT_PAGER. |
| `log.showSignature=false`, `format.pretty=medium` | a signature check runs `gpg.program` or `gpg.<format>.program`; a `%G` in a config-set default format does too | `git-config(1)` log.showSignature, format.pretty, gpg.*. |
| `protocol.allow=never`, `GIT_NO_LAZY_FETCH=1`, `GIT_TERMINAL_PROMPT=0` | no transport: `core.sshCommand`, `remote.<name>.uploadpack`, `url.<base>.insteadOf`, `ext::`, a credential helper or `core.askPass` never get a connection to serve; a partial clone never fetches | `git(1)` GIT_NO_LAZY_FETCH, `git-config(1)` protocol.allow. |
| `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_REPLACE_OBJECTS=1` | no optional index write; replace refs cannot change what the review reads | `git(1)`. |
| `diff.ignoreSubmodules=all`, `status.submoduleSummary=false`, `submodule.recurse=false`, `--ignore-submodules=all` | a dirty-submodule check runs git inside the submodule, under that repo's own config | `git-config(1)`. |
| `--no-ext-diff --no-textconv` on diff, show and log; `--no-textconv` on blame and grep | `diff.external`, `diff.<driver>.command`, `diff.<driver>.textconv` from any scope or a `.gitattributes` `diff=` line | Added by the wrapper, never typed. An empty `-c diff.external=` is not a documented off switch, the flags are. |

Refused, not overridden: a `filter.<driver>.clean`, `smudge` or `process` in the repo's own config (local, worktree or an include). An empty value is not a documented "off" for a filter, and a clean filter runs on a stat-dirty worktree read. Global and system filters are already off.

`.gitattributes` alone runs nothing: `filter=` and `diff=` only name drivers, which come from config; `working-tree-encoding`, `ident` and `eol` are done inside git; `export-subst` applies to `git archive` only.

## 2. Verbs and arguments

Verbs: log, diff, show, status, rev-parse, blame, ls-files, merge-base, grep, cat-file (`-t`, `-s`, `-p` or `-e` and one object). This is the gate's old git list plus status and cat-file, which the overrides make safe. Every flag is on a per-verb list (`VERBS` in the script, `GIT_READ_FLAGS` in the gate; a test keeps them equal).

Every word is plain: letters, digits, `- _ . / :`. So no word holds `=`, `%`, a quote, a glob, `~` or `^`. That rules out `-c`, `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`, `-C`, `--upload-pack`, `--ext-diff`, `--textconv`, `--output`, `-o`, `--no-index`, `--open-files-in-pager`, `-O`, `--format`, `--pretty`, `--show-signature`, `-f <file>`, `--recurse-submodules`. A value goes in the next word (`-n 5`, `--since 2.weeks`, `-L 10`). Use a SHA where you would type `HEAD~1`.

Paths and revisions: no absolute path, no `..` path part (a range `a..b` is fine), no leading `:` (pathspec magic or `:/text`), no `-` (stdin). The cwd must be inside a git work tree.

Aliases: only the literal verbs run, and `git-config(1)` alias says aliases that "hide existing Git commands are ignored". A test plants `alias.log` and `alias.diff.command` and shows the builtin runs.

Network reads: none. `fetch`, `ls-remote`, `pull`, `clone` and `remote` are not verbs here; the standards pass reads the default branch with one `gh api` GET (#4701).

## 3. How the gate recognises it

The gate allows `node <CLAUDE_PLUGIN_ROOT>/skills/review-pr/scripts/git-read.mjs ...` only when the path is exactly that string, the whole command is one plain call (letters, digits, `- _ . / :` and spaces: no variable set, nothing chained, no quote, glob, redirect or `$`), and the words pass the same verb and flag lists. A renamed copy, a copy elsewhere or a `..` path to it denies. The gate denies raw `git` even after the report. Only review-pr registers this hook.

The review gate is on until you type /ork:review-pr --done. It comes back when a new review starts, also one Claude starts for you, and it can come back in a very long conversation. Type the command again to release it, or use /clear. A resumed session starts without the gate, so start the review again there. Posting requires `--post` in the current turn. Consent does not survive compaction.

Skill steps that ran git now call the wrapper: the `range` target row, Phase 4.6 `REPO = ... rev-parse --show-toplevel`, and the staged diff handed to `ork:rule-check` and `ork:review-fanout` (`git-read.mjs diff <range> --stage`, passed as `diffFile`). `collect-rules.mjs` imports the same runner for its `rev-parse`, `ls-tree` and `show`.

## 4. Fail closed

On a refusal the wrapper prints one line, `git-read: refused: <reason>`, and exits 2 before git runs the read: a verb or flag off the list, a word that is not plain, a path out of the repo, a cwd outside a work tree, git config git cannot read, a filter driver in it, or `core.worktree` or `core.bare=true` in it. The gate also refuses when `gitConfigPrograms` returns null (config unreadable) or names a program key, as before.

## 5. git-lfs

With global config off, the `filter.lfs.*` drivers that `git lfs install` writes to `~/.gitconfig` do not run inside the skill. A read of an LFS-tracked file shows its pointer text (`version https://git-lfs.github.com/spec/v1`, `oid`, `size`), not the content. Review LFS content another way. A repo with `git lfs install --local` is refused, as before.

## Known limits

- git is the first `git` on the caller's `PATH`. The gate refuses writes into `PATH` dirs, but a fake `git` already there would run.
- `resolve-target.sh` still runs `git rev-parse --verify` and `git remote get-url` itself: neither refreshes the index, prints a diff, signs or opens a transport, so no config key reaches a program there.
- Fixed on #5565: `core.worktree` (in `.git/config`, an include, or `config.worktree` under `extensions.worktreeConfig`) used to let the repo point the work tree at an ancestor such as HOME, so `diff`, `status`, `ls-files --others` and `grep --untracked` printed files outside the repo. The wrapper now finds the work tree from the directory alone (the nearest cwd ancestor holding `.git`) and passes `--work-tree=<that dir>` before the verb on every git call, and it refuses a repo config that sets `core.worktree`, or `core.bare` to any value git itself reads as true (git's own bool parse, so `2`, `-1` and `0x1` count; a value git cannot parse is refused too). No `--git-dir` is passed, so git still discovers the repository itself, as before. The caller still cannot type a global option: its words start at the verb.
