# Optional guards

Report `ork: no hooks, by design`. The absence of a hooks directory in ork or ork-codex is healthy.

1. Run `claude plugin list --json`. Find the exact ID `ork-guards@orchestkit` and its enabled state. If absent or disabled, say so and stop this check. Do not offer to repair ork. If the command fails, report unknown.
2. For an enabled install, inspect its own `.claude-plugin/plugin.json` userConfig booleans and the matching options shown in `/config`. If needed, read only the named boolean keys under `pluginConfigs["ork-guards@orchestkit"].options` in user settings. Never print the settings file. Ignore project settings and old override files. If a managed value or effective setting is unclear, report unknown.
3. List each guard title as on or off. Only explicit false turns off a guard. MCP redaction and credential retention default off. Retention is inactive when redaction is off.
4. Check `node --version` (16 or newer), the guard plugin's `hooks/hooks.json`, `hooks/bin/run-hook.mjs` and the pretool, posttool and skill bundles in `hooks/dist/`. Report missing files and any hook failure notices separately. Configuration alone does not prove the guard ran.
