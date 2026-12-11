# OrchestKit

OrchestKit (`ork`) is a Claude Code plugin with skills, agents and a small set of guard hooks for planning, building, reviewing and shipping software. Open source, MIT.

## Install

```bash
claude plugin install ork --marketplace yonatangross/orchestkit
```

Then run `/ork:setup`. The wizard scans your repository, recommends skills and writes MCP configuration.

## What it runs

- **Skills and agents** are instructions that Claude follows. Some of them run commands such as `git` and `gh`, or call services you configure.
- **Guard hooks** check Bash, Write and Edit calls for secrets and destructive or data-sending commands, guard credential prompts, mask known secret formats in tool output, and compress large MCP results.
- **Session handoff** writes a small file in your repository's git directory and adds one line at the next start. It makes no model call and no network request. Set `ORK_HANDOFF=0` to turn it off.
- Hooks run on your own `node` and are registered in `hooks/hooks.json`.

## Links

- Documentation: https://orchestkit.dev/docs
- Issues and support: https://github.com/yonatangross/orchestkit/issues
- Source: https://github.com/yonatangross/orchestkit
- Privacy: https://orchestkit.dev/privacy
