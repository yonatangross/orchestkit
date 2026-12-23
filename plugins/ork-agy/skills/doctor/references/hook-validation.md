# Optional guards

Report `ork: no hooks, by design`. The absence of a hooks directory in ork or ork-codex is healthy.

1. Run `claude plugin list --json`. Find the exact ID `ork-guards@orchestkit` and its enabled state. If the command fails, report unknown. If the plugin is absent or disabled, print the matching line as a warning, never as a failure, then stop this check. Do not offer to repair ork.
   - Absent: `No command guards. OrchestKit 13.0.0 removed them from ork. To add them, run: /plugin install ork-guards@orchestkit`
   - Disabled: `No command guards. ork-guards is installed but off. To turn it on, run: /plugin enable ork-guards@orchestkit`
   - In Cursor or Codex, skip this step and print no warning. ork-guards exists only for Claude Code.
2. For an enabled install, inspect its own `.claude-plugin/plugin.json` userConfig booleans and the matching options shown in `/config`. If needed, read only the named boolean keys under `pluginConfigs["ork-guards@orchestkit"].options` in user settings. Never print the settings file. Ignore project settings and old override files. If a managed value or effective setting is unclear, report unknown.
3. List each guard title as on or off. Only explicit false turns off a guard. MCP redaction and credential retention default off. Retention is inactive when redaction is off.
4. Actually start Node. Run `python3 "${CLAUDE_SKILL_DIR}/scripts/check-node.py"` in the same environment as the hooks. It runs `node -p "process.versions.node"`, allows three seconds and requires a release version of at least 16. Report the diagnostic on failure. If Python is unavailable, run `node -p "process.versions.node"` directly with a 3000 ms tool timeout and check the exit code and version. A path lookup alone cannot detect a broken shim.
5. Check the optional plugin's `hooks/hooks.json`, `hooks/bin/run-hook.mjs` and the pretool, posttool and skill bundles in `hooks/dist/`. Report missing files and hook failure notices separately. Configuration alone does not prove the guard ran.
