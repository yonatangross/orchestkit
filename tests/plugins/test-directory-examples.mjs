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
    for (const [i, line] of lines.entries()) {
      const marker = /^\s*(```|~~~)/.exec(line)?.[1];
      if (file.endsWith(".md") && marker) {
        if (!fence) {
          fence = marker;
          let end = i + 1;
          while (end < lines.length && !lines[end].trimStart().startsWith(fence)) end++;
          example = lines.slice(i + 1, end).join("\n");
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
  console.error("Replace environment credentials with test placeholders:\n" + failures.join("\n"));
  process.exitCode = 1;
} else console.log("PASS: no example forwards an environment credential");
