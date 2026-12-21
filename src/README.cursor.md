# OrchestKit for Cursor

OrchestKit gives you {skills} skills and {agents} agents for planning changes,
writing code and reviewing pull requests. You can start a task with a slash
command or ask the agent to use a skill by name.

## Install

1. Open **Customize → Plugins → Browse Marketplace → Add Marketplace → Import from GitHub**.
2. Paste `https://github.com/yonatangross/orchestkit`.
3. Choose **User** scope and import the marketplace. Install **ork**.
4. Open a new chat in your project. Type `/` to find a command.

No extra configuration or MCP server is required.

## Try it

- `/brainstorm How can we add offline search without copying the whole database?`
- `/implement Add a clear button to the search box and test keyboard focus.`
- `/review-pr 123` reviews a pull request. Install the GitHub CLI (`gh`) and sign in with `gh auth login` first. Replace 123 with a PR number from your repository.

## What runs in Cursor

The plugin includes commands, rules, skills and agents. Its Claude Code hooks do not run in Cursor.
They cannot block commands, mask secrets or write a session handoff here.

[MIT licence](LICENSE) · [Documentation](https://orchestkit.dev/docs/compatibility) · [Source and issues](https://github.com/yonatangross/orchestkit)
