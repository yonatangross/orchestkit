# Floo Deployment

Reference for deploying an application to Floo, a platform where an agent builds and
runs production web apps: hosting, managed Postgres, sign-in for people and agents,
scheduled jobs, file storage, secrets and environment variables, and logs, all managed
through a remote MCP server and API. Where Railway is configured with a `railway.json`
file in the repo, Floo is configured by the agent through MCP tool calls, so there is
no Floo config file to commit.

Docs: https://getfloo.com/docs/guides/mcp

## When to Use

| Factor | Floo | Railway |
|--------|------|---------|
| Configuration | Agent calls MCP tools | `railway.json` plus Nixpacks |
| Database | Managed Postgres provisioned alongside the app | Managed databases provisioned per service |
| Auth, cron, storage | Built in (sign-in, scheduled jobs, file storage) | Separate services or add-ons |
| Use when | The agent should ship and operate the whole app end to end | A repo-committed build/deploy config is the source of truth |

## Connect the MCP Server

The Floo MCP server is remote (Streamable HTTP) at `https://api.getfloo.com/mcp` and
exposes 40 tools. Authenticate with OAuth, or with a Floo API key sent as a Bearer
token. Keep the key in an environment variable, never in a committed file:

```bash
export FLOO_KEY="<your Floo API key>"
```

```json
{
  "mcpServers": {
    "floo": {
      "type": "http",
      "url": "https://api.getfloo.com/mcp",
      "headers": {
        "Authorization": "Bearer ${FLOO_KEY}"
      }
    }
  }
}
```

## Deploy Flow

1. **Create the app** through the MCP tools, pointing Floo at the application source.
2. **Provision Postgres** for the app if it needs a database, and read the connection
   string Floo returns for it.
3. **Set environment variables and secrets** on the app (for example the database
   connection string under the name the app already expects, such as `DATABASE_URL`).
   Secrets live in Floo, not in the repo.
4. **Deploy** and wait for the deploy to report healthy before calling it done.
5. **Verify**: open the deployed URL, hit the app's health endpoint, and read the
   deploy and runtime logs through MCP if anything fails.
6. **Add the extras the app needs**: scheduled jobs for cron work, file storage for
   uploads, and sign-in if people or other agents need authenticated access.

## Environment Variables

| Variable | Where it lives | Description |
|----------|----------------|-------------|
| `FLOO_KEY` | The agent's environment (local or CI secret) | Floo API key used as the MCP Bearer token |
| `DATABASE_URL` | App secret in Floo | Postgres connection string, under whatever name the app reads |
| App secrets | App secrets in Floo | API keys and tokens the running app needs |

## Examples

### Node.js API with Postgres

1. Create the app and provision Postgres.
2. Set `DATABASE_URL` from the provisioned database, plus any app secrets.
3. Deploy with the app's normal start command (for example `npm start`), run
   migrations against the Floo Postgres database before or during release, and
   confirm `GET /health` returns 200 on the deployed URL.

### Python FastAPI

1. Create the app and provision Postgres.
2. Set `DATABASE_URL` and app secrets.
3. Deploy serving on the port Floo assigns (for example
   `uvicorn main:app --host 0.0.0.0 --port $PORT`), then confirm `GET /health`
   returns 200 and check the logs through MCP.

### Scheduled job (no web traffic)

Create a scheduled job on Floo with a cron expression (for example `*/15 * * * *`)
instead of a long-running worker service, and check its run logs after the first
scheduled execution.

## Anti-Patterns

**Incorrect:**
- Committing `FLOO_KEY` or app secrets to the repo or an MCP config file
- Reporting a deploy as done before the health check passes on the deployed URL
- Running migrations against a local or staging database and assuming production
  picked them up
- Adding a separate cron host or object-storage account when Floo scheduled jobs
  and file storage cover the need

**Correct:**
- Keep `FLOO_KEY` in the environment and app secrets in Floo
- Verify the deployed URL and logs after every deploy
- Provision Postgres next to the app and wire its connection string as a secret
- Fetch current Floo tool names and arguments from
  https://getfloo.com/docs/guides/mcp instead of guessing them
