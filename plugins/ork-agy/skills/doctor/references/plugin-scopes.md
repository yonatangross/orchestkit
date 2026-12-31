# Plugin scopes (Check 0)

Script: `scripts/check-plugin-scopes.cjs`. It reads `installed_plugins.json` and the settings files, and writes nothing.

## Which record Claude Code selects

A plugin can have one install record per scope (and one per project). Measured on 2026-12-23, on a release newer than the newest one this repo tracks, with throwaway config directories, reading the plugin path from the session's init event:

| Records in file order | Selected |
|---|---|
| user 1.0.0, project 2.0.0 | 1.0.0 (user) |
| project 2.0.0, user 1.0.0 | 2.0.0 (project) |
| user 1.0.0, local 3.0.0 | 1.0.0 (user) |
| local 3.0.0, project 2.0.0 | 3.0.0 (local) |

The first record that applies to the folder wins. A project or local record applies in its folder, in git subfolders and in linked worktrees. It does not apply in a subfolder of a folder that is not a git repository.

This is measured behavior, not a documented rule, and it says which record is picked, not that the plugin loaded. It does not load when it is off or has no `enabledPlugins` entry, when marketplace policy blocks its marketplace, or before the folder is trusted.

The docs cover two other orders, and neither picks the record:

- Enablement: settings precedence, managed over local over project over user ([plugin loading](https://code.claude.com/docs/en/plugins/loading)).
- `claude plugin update` without `--scope` (2.1.281+): local, project, user, then managed ([CLI reference](https://code.claude.com/docs/en/plugins/cli-reference)).

`claude plugin details` is not used: with a relative plugin path in the marketplace (ork's case) it showed the marketplace version while the session loaded another.

Not measured: managed records. The script says `could not check` when one is present.

In a linked worktree both `.claude/settings.local.json` files count. Per key, the main checkout's file wins (measured in a session), then the worktree's own, then project settings. In a git subfolder, which project and local files count differs by case (ordinary repo, linked worktree, home folder as the repo). The script does not model that: a key it needs, found in any project or local file from the repo root down, gives `could not check`. Run it from the repo root for a definite answer there.

## Update commands

The script prints `claude plugin update` only. It never prints a ready uninstall command: removing the last copy of a plugin can delete its saved data and options ([CLI reference](https://code.claude.com/docs/en/plugins/cli-reference)). Versions are ordered by SemVer 2.0.0. When the order is not certain (not SemVer, or two strings that differ only in build metadata), it prints an update for each copy and says so.

## Shared name

`ork` and `ork-alpha` are two marketplace names for a plugin called `ork`, so both answer to `/ork:` commands. `WARN shared-name` means that both are installed for this folder and that neither is known to be off.

## What OK means

OK is printed only for what the files read here prove. Anything else is `WARN` or `UNOBSERVABLE`. It does not prove that the plugin loads in a session: folder trust, load errors, server-managed settings and launch flags are not read.

A settings level that cannot be read, including managed drop-in files the script does not merge, is never skipped to reach a lower one.
