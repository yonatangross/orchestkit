# Moving to OrchestKit 13

13.0.0 removed the command guards that OrchestKit ran until now, and every other hook. Nothing replaces them. Claude Code will not tell you when you update.

The skills and agents stay. The plugin starts no process on its own.

Version 12.4.0 said that the guards would move to a separate plugin, `ork-guards`. That plan was dropped and the plugin was never released. There is nothing to install.

## Before you update

Claude Code still applies its own permission mode. In bypass mode you now get neither a prompt nor a guard. If you relied on the guards there, switch back to regular permissions first.

Use what Claude Code has built in:

- [Permission rules](https://code.claude.com/docs/en/permissions): deny or ask for the commands and files you name. `/ork:setup` can write a set of deny rules to your user settings. It shows them first and writes only after your yes.
- [Sandbox](https://code.claude.com/docs/en/sandboxing): limits which files and hosts a shell command can reach. The settings to paste are in [operator-scope settings](../src/skills/setup/references/configure/references/operator-scope-settings.md).

These are not the same checks. For example, no permission rule or network list judges a script that is piped from an allowed host into a shell.

Run `/ork:doctor` after the update. It reports which of these settings are missing.

## What stopped

- Checks before a command or an edit: secrets, destructive commands, running downloaded code, `npm ci` and `bun install` through a linked dependency tree, and holding releases in unattended runs.
- Masking of secrets, email addresses and phone numbers in tool results. The separate `secrets-veil` mod masks secret values. You install it yourself.
- The check on MCP forms that ask for a secret.
- The gate that stopped `/ork:review-pr` from posting. The skill still posts only when you type `--post`, but this is now an instruction to the model, not a lock. Review with a read-only GitHub token. `/ork:review-pr --done` has nothing to release any more.
- Automatic session notes. Save one with `/ork:memory handoff finish the tests`, then use `/ork:memory resume` to recheck it. Existing notes remain readable.
- The log level setting `ORCHESTKIT_LOG_LEVEL` and the other hook settings. They have no effect. You can delete them.
- The hook reports of the analytics skill. Its cost, trends and session reports stay.
- The hook collector in the Codex pack.

## Files you can delete

Older versions wrote hook logs. Nothing reads or adds to them any more:

- `~/.claude/analytics/hook-timing.jsonl` and `~/.claude/analytics/mcp-transforms.jsonl`
- `~/.claude/logs/ork/`
- `.claude/state/secret-audit.jsonl` and `.claude/memory/sessions/` in your projects

## If you use ork-lite

The first stable update to 13 takes `ork-lite` off the marketplace list and renames it to `ork`, which now ships the same skills and agents without hooks. If you have both installed, keep `ork` and remove `ork-lite` in `/plugin`.

## Channels

Stable users move to 13 when the marketplace update pins `ork` to it. The `ork-alpha` channel follows main and can change earlier. To stay on 12.x for now, turn off auto-update for the orchestkit marketplace in `/plugin`.
