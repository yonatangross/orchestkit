If you use Claude Code in bypass mode, 13.0.0 removes a safety net. Run `/plugin install ork-guards@orchestkit` to restore command checks.

# Moving to OrchestKit 13

In 12.x, a guard that could not start blocked the call. In ork-guards, Claude Code warns you and the call continues under its own permission rules.

From 13.0.0, the usual `ork` install keeps the skills and agents. It starts zero hook processes. Claude Code still applies its own permission mode. In bypass mode you can get neither a prompt nor a guard, so switch back to regular permissions before upgrading if you rely on those checks.

Install the optional plugin separately. Claude Code asks for your choices on enable. Review them later in `/config`. Each guard starts on. MCP redaction and retention of credential results start off, including when you previously enabled them in ork. Check your choices after upgrading. Legacy override files have no effect.

A guard turns off only when Claude Code passes `false` and your user settings save that choice for `ork-guards@orchestkit`. Each MCP option requires `true` in both places. A project environment variable alone cannot grant permission to store a credential. If the runner cannot verify a requested change, it warns once per call and uses the default. This includes local plugin directories outside the marketplace cache.

Claude Code can disable the entire plugin through a trusted project's `enabledPlugins` setting. Check which plugins are active before relying on these guards.

| Completed event | ork alone | With ork-guards defaults | All options on |
| --- | ---: | ---: | ---: |
| Bash | 0 | 2 | 2 |
| Read, Grep or Glob | 0 | 1 | 1 |
| Write or Edit | 0 | 1 | 1 |
| MCP, except matched GitHub writes | 0 | 1 | 1 |
| Matched GitHub review write | 0 | 2 | 2 |
| Prompt submission | 0 | 1 | 1 |
| Skill invocation | 0 | 1 | 1 |

Bash and matched GitHub writes start one process before the call and one after it. A refused call skips the result hook. A switched off check still starts its process. When all checks for that entry are off, the process exits before loading a bundle. This includes the MCP result hook, which starts on every MCP call even with redaction off. Prompt and Skill hooks track when a review starts. No hook matches every tool.

The posting gate covers Bash and matched GitHub MCP writes during a review. Use the same release of both plugins. A missing or changed review script cannot be used to post. This narrower gate does not inspect other tools or protect every file write. Use a read-only token for review.

If Node is missing or the runner crashes, Claude Code reports the hook failure and continues with its own permission rules. A guard that returns a denial still stops the call. If you see a warning, restore Node or reinstall the plugin before relying on checks.

Automatic session notes are gone. Save a note with `/ork:memory handoff finish the tests`, then use `/ork:memory resume` to recheck it. Existing notes remain readable. Codex no longer ships the four passive hooks or their collector.
