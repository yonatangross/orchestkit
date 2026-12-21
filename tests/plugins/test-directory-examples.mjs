// Directory review covers examples, even when their destination is localhost.
// Check the source before the build duplicates skills into command files.
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

// Hook files are outside the example roots. Keep their exclusions explicit
// if the scan expands to include hooks. Never exempt an entire skill.
const live = new Set([
  "src/hooks/bin/run-hook.mjs",
  "src/hooks/src/skill/review-post-gate.ts",
  "src/skills/analytics/scripts/outcomes.mjs",
]);
// These workflow templates teach the actual login step. Keep the exception
// limited to the specific binding, never the rest of the workflow.
const workflowBindings = new Map([
  ["src/skills/devops-deployment/scripts/github-actions-pipeline.yml", "password: ${{ secrets.GITHUB_TOKEN }}"],
  ["src/skills/expect/references/ci-integration.md", "ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}"],
]);
const credentialName = /(?:TOKEN|API[_-]?KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH_KEY|ACCESS_KEY|PRIVATE_KEY|BEARER|COOKIE|(?:^|_)(?:PAT|JWT|PASS)|^KEY)$|^API_KEY_\w+$/i;
const environment = /(?:\$\{?(?:env:)?|(?:process|import\.meta)\.env(?:\.|\[\s*['"])|(?:os\.(?:getenv|environ\.get)|Deno\.env\.get)\(\s*['"]|(?:os\.environ|\bENV)\[\s*['"])(\w+)/gi;
const secret = /\$\(\s*gh\s+auth\s+token\b|\$\{\{\s*secrets(?:\.|\[)/i;
const sink = /\b(?:curl|wget|fetch|authorization|bearer|headers?|fill|post|send|--data|(?:client_?secret|password|token|apiKey)(?=['"]?\s*:)|api_key|api-key|x-api-key|claude -p|cookies set|storage local set|requests\.\w+|axios\.\w+)\b|https?:\/\/|> .*\.api-key/i;

// Remove only the harmless use, so a second reference can still be flagged.
// A separate line in the same fence may contain the request.
function forwards(line, example = line) {
  const code = line
    .replace(/\b(?:set|export|define)\s+`\$\{?\w+\}?`(?=\s|[.,;]|$)/gi, "")
    .replace(/[?&]page=\$(?:PAGE_TOKEN\b|\{PAGE_TOKEN\})/g, "")
    .replace(/(?:\[\[?|\btest)\s+-[zn]\s+["']?\$(?:\w+|\{\w+(?::-)?\})["']?(?=\s|\]|$)/g, "");
  if (!sink.test(example)) return false;
  if (secret.test(code)) return true;
  for (const match of code.matchAll(environment)) {
    if (credentialName.test(match[1])) return true;
    // A credential field gives even a generic variable like X its meaning.
    if (/\bapi[_-]?key["']?\s*:\s*["']?$/i.test(code.slice(0, match.index))) return true;
  }
  return false;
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
  // A default may be empty or made of placeholder words. Any other text could
  // be a real key.
  const reference = /^\$\{[A-Za-z_]\w*(?::-<?(?:(?:your|my|test|example|dummy|placeholder|changeme|default|api|access|key|token|secret|password|here)(?:[-_ ](?!>?\})|(?=>?\})))*>?)?\}$/i;
  for (const server of Object.values(config.mcpServers)) {
    const args = server?.args;
    if (Array.isArray(args)) {
      for (const [i, arg] of args.entries()) {
        if (typeof arg === "string" && arg.startsWith("--api-key=")) {
          if (!reference.test(arg.slice("--api-key=".length))) return true;
          args[i] = "";
          continue;
        }
        if (arg !== "--api-key") continue;
        if (typeof args[i + 1] !== "string") return true;
        if (!reference.test(args[i + 1])) return true;
        args[i + 1] = "";
      }
    }
    for (const fields of [server?.env, server?.headers]) {
      for (const [key, value] of Object.entries(fields ?? {})) {
        if (!/authorization$/i.test(key) && !credentialName.test(key)) continue;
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

const pairs = [
  ['curl -H "Bearer $GH_PAT" https://example.org', 'curl https://example.org/$GH_REPO'],
  ['curl -H "Bearer $JWT"', 'curl -H "Accept: $FORMAT"'],
  ['curl -u "$USER:$PASS" https://example.org', 'curl -u "$USER:fixture" https://example.org'],
  ['curl -H "Bearer $(gh auth token)"', 'curl https://example.org/$(gh repo view)'],
  ['requests.post(url, auth=os.environ.get("APP_PASSWORD"))', 'requests.post(os.environ.get("URL"))'],
  ['fetch(url, {headers: {key: import.meta.env.VITE_API_KEY}})', 'fetch(import.meta.env.VITE_URL)'],
  ['fetch(url, {headers: {key: Deno.env.get("API_KEY")}})', 'fetch(Deno.env.get("URL"))'],
  ['post(url, ENV["API_KEY"])', 'post(ENV["URL"])'],
  ['curl -H "Bearer $env:GITHUB_TOKEN"', 'curl $env:URL'],
  ['curl -H "Bearer ${{ secrets.X }}"', 'curl ${{ vars.URL }}'],
  ['apiKey: process.env.X', 'region: process.env.X'],
  ['See `curl https://example.org/$API_KEY`', 'Set `$API_KEY` in your shell. See https://example.org'],
  ['curl https://example.org/?key=$PAGE_TOKEN', 'curl https://example.org/?page=$PAGE_TOKEN'],
  ['[ -z "$GITHUB_TOKEN" ] || curl -H "Bearer $GITHUB_TOKEN"', '[ -z "$GITHUB_TOKEN" ] && echo "See https://example.org"'],
];
for (const [unsafe, safe] of pairs) {
  test(unsafe, () => assert.ok(forwards(unsafe)));
  test(safe, () => assert.ok(!forwards(safe)));
}
for (const entry of [
  value => ({ args: ["--api-key=" + value] }),
  value => ({ env: { GH_PAT: value } }),
  value => ({ headers: { Authorization: "Bearer " + value } }),
]) {
  for (const [value, unsafe] of [["literal", true], ["${K:-default}", false], ["${K:-default}extra", true],
    ["${K:-}", false], ["${K:-your-api-key}", false], ["${K:-<test token>}", false],
    ["${K:-sk-live-invented}", true], ["${K:-test-4f9a8b7c}", true], ["${K:-keytoken}", true]]) {
    const example = JSON.stringify({ mcpServers: { demo: entry(value) } });
    test(example, () => assert.equal(unsafeMcpConfig(example), unsafe));
  }
}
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
      if (line.trim() === workflowBindings.get(path)) continue;
      if (forwards(line, example || line)) failures.push(path + ":" + (i + 1));
    }
  }
}
if (failures.length) {
  console.error("Use references in MCP config and test placeholders in requests:\n" + failures.join("\n"));
  process.exitCode = 1;
} else console.log("PASS: no example forwards an environment credential");
