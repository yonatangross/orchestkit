# Plugin scopes and unattended updates (Check 0)

Script: `scripts/check-plugin-scopes.cjs`. It reads `installed_plugins.json`, `known_marketplaces.json` and the settings files, and writes nothing.

## Which copy loads

A plugin can have one install record per scope (and one per project). Measured on Claude Code 2.1.357 with throwaway config directories, reading the plugin path from the session's init event:

| Records in file order | Loads |
|---|---|
| user 1.0.0, project 2.0.0 | 1.0.0 (user) |
| project 2.0.0, user 1.0.0 | 2.0.0 (project) |
| user 1.0.0, local 3.0.0 | 1.0.0 (user) |
| local 3.0.0, project 2.0.0 | 3.0.0 (local) |

The first record that applies to the folder wins. A project or local record applies in its folder, in git subfolders and in linked worktrees. It does not apply in a subfolder of a folder that is not a git repository.

This is measured behavior, not a documented rule. The docs cover two other orders, and neither picks the loaded copy:

- Enablement: local settings over project over user ([plugin loading](https://code.claude.com/docs/en/plugins/loading)).
- `claude plugin update` without `--scope` (2.1.281+): local, project, user, then managed ([CLI reference](https://code.claude.com/docs/en/plugins/cli-reference)).

`claude plugin details` is not used: with a relative plugin path in the marketplace (ork's case) it showed the marketplace version while the session loaded another.

Not measured: managed records. The script says `could not check` when one is present.

## Marketplace auto-update

Source: [When auto-update runs](https://code.claude.com/docs/en/plugins/loading). The first that applies decides:

1. `autoUpdate` on the marketplace's `extraKnownMarketplaces` entry in a settings file.
2. `autoUpdate` in `known_marketplaces.json` (the `/plugin` Marketplaces toggle writes it).
3. Off, for a third-party marketplace such as orchestkit.

`DISABLE_UPDATES=1`, `DISABLE_AUTOUPDATER=1` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` turn it off, unless `FORCE_AUTOUPDATE_PLUGINS=1`. The docs describe the update pass for interactive sessions; it changes the files on disk that later sessions load.

Not read: server-managed settings and a `--settings` file passed at launch.
