// Directory review covers examples, even when their destination is localhost.
// Check the source before the build duplicates skills into command files.
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Hook files are outside the example roots. Keep their exclusions explicit
// if the scan expands to include hooks. Never exempt an entire skill.
const live = new Set([
  "src/hooks/bin/run-hook.mjs",
  "src/hooks/src/skill/review-post-gate.ts",
  "src/skills/analytics/scripts/outcomes.mjs",
]);
const credential = /(?:\$\{?|process\.env(?:\.|\[['"])|os\.(?:getenv\(['"]|environ\[['"]))\w*(?:TOKEN|API_?KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH_KEY|ACCESS_KEY|PRIVATE_KEY|BEARER|COOKIE|\bKEY)\b|\$\{?API_KEY_\w+/i;
const sink = /\b(?:curl|wget|fetch|authorization|bearer|headers?|fill|post|send|--data|(?:client_?secret|password|token)(?=['"]?\s*:)|api_key|api-key|x-api-key|claude -p|cookies set|storage local set|requests\.\w+|axios\.\w+)\b|https?:\/\/|> .*\.api-key/i;
// Also catch a credential on a separate line of the same fenced example
// (e.g. a token assigned before the HTTP call). Do not join unrelated prose.
function forwards(line, example = line) {
  return credential.test(line) && sink.test(example);
}

// Claude Code expands references in .mcp.json. Only exempt entire variable
// values in credential fields of a parsed server entry, never shell commands.
function unsafeMcpConfig(example) {
  if (!example.includes('"mcpServers"')) return undefined;
  let config;
  try {
    config = JSON.parse(example);
  } catch {
    return undefined; // Fall back to scanning the original lines.
  }
  if (!config?.mcpServers) return undefined;
  const reference = /^\$\{[A-Za-z_]\w*\}$/;
  for (const server of Object.values(config.mcpServers)) {
    // The stdio example passes the key as a separate argument.
    const args = server?.args;
    if (Array.isArray(args)) {
      for (const [i, arg] of args.entries()) {
        if (arg !== "--api-key") continue;
        if (!reference.test(args[i + 1])) return true;
        args[i + 1] = "";
      }
    }
    for (const fields of [server?.env, server?.headers]) {
      for (const [key, value] of Object.entries(fields ?? {})) {
        if (!/(?:authorization|api[_-]?key|token|password|secret)$/i.test(key)) continue;
        if (typeof value !== "string") return true;
        const ref = /^authorization$/i.test(key) ? value.replace(/^Bearer /i, "") : value;
        if (!reference.test(ref)) return true;
        delete fields[key];
      }
    }
  }
  // Other fields (including commands and URLs) still get the normal check.
  return forwards(JSON.stringify(config));
}

for (const key of ["${TEST_API_KEY}", "example-literal", "$TEST_API_KEY"]) {
  const unsafe = key !== "${TEST_API_KEY}";
  for (const entry of [
    { env: { API_KEY: key } },
    { headers: { Authorization: "Bearer " + key } },
    { command: "npx", args: ["context7-mcp", "--api-key", key] },
  ]) {
    assert.equal(unsafeMcpConfig(JSON.stringify({ mcpServers: { demo: entry } })), unsafe);
  }
}
assert.ok(unsafeMcpConfig(JSON.stringify({ mcpServers: { demo: {
  command: "curl", args: ["-H", "Bearer ${TEST_API_KEY}"],
} } })));

for (const example of [
  'curl -H "Authorization: Bearer $GITHUB_TOKEN" https://example.org',
  'fetch("https://example.org/?key=" + process.env.API_KEY)',
  'headers = {"x-key": os.environ["MY_SECRET"]}',
  'agent-browser fill @e2 "${APP_PASSWORD}"',
]) assert.ok(forwards(example), example);
assert.ok(forwards("const key = process.env.OPENAI_API_KEY", "fetch(url, {headers: {key}})"));
assert.ok(!forwards('curl -H "Authorization: Bearer <test token>" https://example.org'));

const failures = [];
for (const root of ["src/skills", "src/agents", "src/shared"]) {
  for (const file of readdirSync(root, { recursive: true })) {
    const path = root + "/" + file;
    if (live.has(path) || !/\.(md|mjs|js|ts|py|sh|json|ya?ml)$/.test(file)) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    let fence = "";
    let example = "";
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const marker = /^\s*(```|~~~)/.exec(line)?.[1];
      if (file.endsWith(".md") && marker) {
        if (!fence) {
          fence = marker;
          let end = i + 1;
          while (end < lines.length && !lines[end].trimStart().startsWith(fence)) end++;
          example = lines.slice(i + 1, end).join("\n");
          const unsafe = unsafeMcpConfig(example);
          if (unsafe !== undefined) {
            if (unsafe) failures.push(path + ":" + (i + 1) + " (MCP credential)");
            i = end;
            fence = "";
            example = "";
          }
        } else if (marker === fence) {
          fence = "";
          example = "";
        }
        continue;
      }
      if (path === "src/skills/security-patterns/SKILL.md" &&
          line.trim() === '"envVars": [{ "name": "GITHUB_TOKEN", "mode": "deny" }]') continue;
      if (forwards(line, example || line)) failures.push(path + ":" + (i + 1));
    }
  }
}
if (failures.length) {
  console.error("Use references in MCP config and test placeholders in requests:\n" + failures.join("\n"));
  process.exitCode = 1;
} else console.log("PASS: no example forwards an environment credential");
