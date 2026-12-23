# Plugin scopes and unattended updates (Check 0)

Script: `scripts/check-plugin-scopes.cjs`. It reads `installed_plugins.json`, `known_marketplaces.json` and the settings files, and writes nothing.

## Which record Claude Code selects

A plugin can have one install record per scope (and one per project). Measured on 2026-12-23, on a release newer than the newest one this repo tracks, with throwaway config directories, reading the plugin path from the session's init event:

| Records in file order | Selected |
|---|---|
| user 1.0.0, project 2.0.0 | 1.0.0 (user) |
| project 2.0.0, user 1.0.0 | 2.0.0 (project) |
| user 1.0.0, local 3.0.0 | 1.0.0 (user) |
| local 3.0.0, project 2.0.0 | 3.0.0 (local) |

The first record that applies to the folder wins. A project or local record applies in its folder, in git subfolders and in linked worktrees. It does not apply in a subfolder of a folder that is not a git repository.

This is measured behavior, not a documented rule, and it says which record is picked, not that the plugin loaded. It does not load when it is off or has no `enabledPlugins` entry, when marketplace policy blocks its marketplace, or before the folder is trusted. An independent review could not repeat the measurement: managed policy on that machine blocked the fixture marketplace.

The docs cover two other orders, and neither picks the record:

- Enablement: settings precedence, managed over local over project over user ([plugin loading](https://code.claude.com/docs/en/plugins/loading)).
- `claude plugin update` without `--scope` (2.1.281+): local, project, user, then managed ([CLI reference](https://code.claude.com/docs/en/plugins/cli-reference)).

`claude plugin details` is not used: with a relative plugin path in the marketplace (ork's case) it showed the marketplace version while the session loaded another.

Not measured: managed records. The script says `could not check` when one is present.

In a linked worktree the main checkout's `.claude/settings.local.json` applies, over the worktree's own file (measured the same way). The script says `could not check` when only the worktree has one, and when a subfolder has its own settings files.

## Update commands

The script prints `claude plugin update` only. It never prints a ready uninstall command: removing the last copy of a plugin can delete its saved data and options ([CLI reference](https://code.claude.com/docs/en/plugins/cli-reference)). Versions are ordered by SemVer 2.0.0. When the order is not certain (not SemVer, or two strings that differ only in build metadata), it prints an update for each copy and says so.

## When ork-guards counts

Only when its `enabledPlugins` value is `true` at the deciding level, its cache folder exists, and managed settings do not restrict marketplaces. A marketplace plugin with no entry stays off ([enabledPlugins](https://code.claude.com/docs/en/settings-reference#enabledplugins)). Restrictions are not evaluated, so they give `could not check`.

## Marketplace auto-update

Source: [When auto-update runs](https://code.claude.com/docs/en/plugins/loading). The first that applies decides:

1. `autoUpdate` on the marketplace's `extraKnownMarketplaces` entry, by [settings precedence](https://code.claude.com/docs/en/settings).
2. `autoUpdate` in `known_marketplaces.json` (the `/plugin` Marketplaces toggle writes it).
3. Off, for a third-party marketplace such as orchestkit.

A value that is present but not `true` or `false` is `could not check`.

`DISABLE_UPDATES=1`, `DISABLE_AUTOUPDATER=1` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` turn it off, unless `FORCE_AUTOUPDATE_PLUGINS=1`. A settings `env` value overwrites the shell's, by settings precedence ([env](https://code.claude.com/docs/en/settings-reference#env)). The docs disagree on whether any value of the third variable counts, so another value is `could not check`.

The script judges auto-update twice, for this folder and for other folders (user and managed settings only), and warns when either is on: the updated files are shared by every folder.

The docs describe the update pass for interactive sessions. Not read: server-managed settings and a `--settings` file passed at launch.

A settings level that cannot be read, including managed drop-in files the script does not merge, is never skipped to reach a lower one.
