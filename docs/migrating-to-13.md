If you use Claude Code in bypass mode, 13.0.0 removes a safety net. Run `/plugin install ork-guards@orchestkit` to restore command checks.

# Moving to OrchestKit 13

The usual `ork` install keeps the skills and agents. It starts zero hook processes. Claude Code still applies its own permission mode. In bypass mode you can get neither a prompt nor a guard, so switch back to regular permissions before upgrading if you rely on those checks.

Install the optional plugin separately. Claude Code asks for your choices on enable. Review them later in `/config`. Each guard starts on. MCP redaction and retention of credential results start off, including when you previously enabled them in ork. Check your choices after upgrading. Legacy override files have no effect.

| Call | ork | With ork-guards, all checks on |
| --- | ---: | ---: |
| Bash | 0 | 2, one before and one after |
| Read, Grep or Glob | 0 | 1 after |
| Write or Edit | 0 | 1 before |
| MCP | 0 | 1 after, plus 1 before matched GitHub review writes |

These are hook processes for a completed call. A refused call skips the result hook. The MCP hook starts even with redaction off and exits before reading the result. The review switch also checks session starts of a review on prompt submission and Skill calls. No hook matches every tool.

The posting gate covers Bash and matched GitHub MCP writes during a review. Use the same release of both plugins. A missing or changed review script cannot be used to post. This narrower gate does not inspect other tools or protect every file write. Use a read-only token for review.

If Node is missing or the runner crashes, Claude Code reports the hook failure and continues with its own permission rules. A guard that returns a denial still stops the call. If you see a warning, restore Node or reinstall the plugin before relying on checks.

Automatic session notes are gone. Save a note with `/ork:memory handoff finish the tests`, then use `/ork:memory resume` to recheck it. Existing notes remain readable. Codex no longer ships the four passive hooks or their collector.
