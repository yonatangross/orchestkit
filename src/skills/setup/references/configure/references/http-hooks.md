# HTTP Hooks and Webhook Telemetry (removed)

OrchestKit 11.0 removed webhook telemetry. Nothing reads `webhookUrl` or `ORCHESTKIT_HOOK_TOKEN`, and nothing sends session events anywhere. The per-event `type: "http"` generator was deleted in #3867, and the HMAC-signed
`http-sink` was deleted with the 11.0 hook cut. OrchestKit ships no hooks at all since 13.0.0.

## Clean up an older install

- `.claude/settings.local.json` may still carry `type: "http"` entries pointing at
  `<url>/cc-event`, written by the old generator. Claude Code still runs them, so
  remove any you do not want.
- `webhookUrl` in `.claude/orchestration/config.json`, `telemetry.sinks[]` in
  `.claude/settings.local.json` and an exported `ORCHESTKIT_HOOK_TOKEN` do nothing now.
  Delete them.

## If you write your own HTTP hook

CC 2.1.71+ validates `url` fields as URLs before expanding `${ENV_VAR}`, so give a
literal URL. A placeholder in `url` fails validation and breaks every hook in that
file. Env var expansion in `headers` works.
