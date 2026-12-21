// Exercise the published instructions together, including the lab copy.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const read = path => readFileSync(path, "utf8");
const config = read("src/skills/setup/references/configure/references/mcp-config.md");
const demo = read("docs/fix--directory-examples-and-texts/index.html");
const browser = read("src/skills/browser-tools/rules/browser-auth-security.md");

test("MCP examples use Claude Code references for both keys", () => {
  const configs = [...config.matchAll(/^```json\n(\{\n[\s\S]*?)\n```/gm)]
    .filter(m => m[1].includes('"mcpServers"')).map(m => JSON.parse(m[1]).mcpServers);
  assert.ok(configs.some(c => c["21st-dev-magic"]?.env.API_KEY === "${TWENTYFIRST_DEV_API_KEY}"));
  assert.ok(configs.some(c => c.context7?.headers?.Authorization === "Bearer ${CONTEXT7_API_KEY}"));
});

test("Sandbox uses local project authentication", () => {
  const guide = read("src/skills/browser-tools/references/upstream-sandbox.md");
  assert.ok(guide.includes("vercel link\nvercel env pull") && !guide.includes("token: \"<test token>\""));
});

for (const provider of ["github", "google", "vercel"]) {
  test(provider + " OAuth samples identify emulator secrets and avoid Google production", () => {
    const guide = read("src/skills/dev/references/emulate-seed/references/upstream-" + provider + ".md");
    const secrets = guide.split("\n").filter(line => /^\s*client(?:Secret|_secret): '/.test(line));
    assert.equal(secrets.length, provider === "google" ? 4 : 1);
    assert.ok(secrets.every(line => /emulator only/i.test(line)));
    assert.ok(!guide.includes("?? 'https://accounts.google.com'"));
  });
}

test("manual login allows two minutes in the guide and demo", () => {
  const wait = 'agent-browser wait --url "**/dashboard" --timeout 120000';
  assert.ok(browser.includes(wait) && demo.includes(wait));
  assert.ok(browser.includes('wait --url "**/authenticated" --timeout 120000'));
});

test("the demo only claims to save a session if it runs state save", () => {
  assert.ok(!/session is saved/i.test(demo) || demo.includes("agent-browser state save"));
});

test("bare auth guidance refers to the current helper instructions", () => {
  const rule = read("src/shared/rules/cc-bare-auth-gotcha.md");
  assert.ok(!/file the workflow writes|apiKeyHelper write step|"do this" block/.test(rule));
});
