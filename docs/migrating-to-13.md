Updating to 13.0.0 removes the guards that OrchestKit ran until now. Nothing in Claude Code will tell you. To keep them, run: `/plugin install ork-guards@orchestkit`

In 12.x, a guard that could not start blocked the call. In ork-guards, Claude Code continues under its own permissions. You may see no warning if Node fails to start or a hook times out.

# Moving to OrchestKit 13

The command works once the marketplace lists `ork-guards`. Until then, use regular permissions, especially if you normally run in bypass mode.

Stable users move to 13 when the marketplace update pins `ork` and lists `ork-guards` together. The release tag alone does neither. Announce the upgrade after the marketplace update merges. The directory mirror may update earlier. The `ork-alpha` channel follows main, so it can lose its hooks before the optional plugin is available. Check both installed versions with `/ork:doctor` before relying on the guards.

From 13.0.0, the usual `ork` install keeps the skills and agents. It starts zero hook processes. Claude Code still applies its own permission mode. In bypass mode you can get neither a prompt nor a guard, so switch back to regular permissions before upgrading if you rely on those checks.

Install the optional plugin separately. Claude Code asks for your choices on enable. Review them later in `/config`. Each guard starts on. MCP redaction and retention of credential results start off, including when you previously enabled them in ork. Check your choices after upgrading. Legacy override files have no effect.

A guard turns off only when Claude Code passes `false` and your user settings save that choice for `ork-guards@orchestkit`. Each MCP option requires `true` in both places. A project environment variable alone cannot grant permission to store a credential. If the runner cannot verify a requested change, it writes one line to stderr and uses the default. This includes local plugin directories outside the marketplace cache.

`ORK_MCP_REDACT_EXEMPT_TOOLS`, `ORCHESTKIT_MCP_TRUNCATION_THRESHOLD` and `ORK_HEADROOM_REVERSIBLE` count only when the `env` block of your user settings holds the same value. A project or a shell export alone has no effect. The same holds for `TMPDIR`, `TMP` and `TEMP` when credential results are kept. Without them the results usually go to `/tmp` on macOS and Linux. On Windows they are then masked and not stored.

A trusted project's `enabledPlugins` can disable the entire plugin. Its `disableAllHooks` can turn off all hooks. Its `env` settings such as `PATH` and `NODE_OPTIONS` can prevent Node from starting. Its own npm or Bun configuration can change what the install checks see. Unattended `claude -p` runs load them without a trust prompt. Enable the plugin at user scope and use `--setting-sources user` to exclude project and local settings. Managed policy still applies. The guards catch common mistakes. They are no sandbox.

| Completed event | ork alone | With ork-guards defaults | All options on |
| --- | ---: | ---: | ---: |
| Bash | 0 | 2 | 2 |
| Read, Grep or Glob | 0 | 1 | 1 |
| Write or Edit | 0 | 1 | 1 |
| NotebookEdit, PowerShell or RemoteTrigger | 0 | 1 | 1 |
| Monitor | 0 | 2 | 2 |
| MCP on another server | 0 | 1 | 1 |
| Any GitHub MCP call | 0 | 2 | 2 |
| Prompt submission | 0 | 1 | 1 |
| `Skill` tool call (processes per invocation) | 0 | 1 | 1 |

Bash and GitHub MCP calls start one process before the call and one after it. Monitor starts two before the call, because Claude Code also runs its Bash checks. A refused call skips the result hook. A switched off check still starts its process. When all checks for that entry are off, the process exits before loading a bundle. This includes the MCP result hook, which starts on every MCP call even with redaction off. Prompt and Skill hooks track when a review starts. No hook matches every tool.

During a review, the gate checks Bash, Write, Edit, NotebookEdit, PowerShell, Monitor, RemoteTrigger and every MCP tool on a server whose name contains GitHub, regardless of case. It does not cover other MCP servers, WebFetch, WebSearch, workflows, agent launches, child sessions or gh invoked through other tools. A Write or Edit passes with a notice that it was not checked when the whole hook input, not only the file text, is over 512 KiB. The 12.x gate read up to 16 MiB, so it could still refuse a large write outside the paths a review may use. Use the same release of both plugins and a read-only token. Plain resume keeps the session marker. A fork starts a new session, so start the review again there. Type `/ork:review-pr --done` to remove the marker, or `/ork-alpha:review-pr --done` on the alpha channel.

When the runner starts but a check cannot, you see `[ork-guards] Guard did not run.` and whether a call or an output was not checked. If only the review check fails, the notice is `[ork-guards] Review check did not run. Reinstall ork-guards.` and the decision of the other checks stands. A denial still stops a call. Check Node and the plugin install after a failure. In unattended runs, add `--include-hook-events` to verbose streaming JSON output to see hook outcomes.

Automatic session notes are gone. Save a note with `/ork:memory handoff finish the tests`, then use `/ork:memory resume` to recheck it. Existing notes remain readable. Codex no longer ships passive hooks or their collector.
