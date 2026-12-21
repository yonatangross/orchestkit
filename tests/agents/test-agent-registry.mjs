import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const readme = readFileSync("src/agents/README.md", "utf8");
const generated = execFileSync(process.execPath, ["scripts/list-invocable-agents.mjs"], {
  encoding: "utf8",
}).trim();
const section = readme.match(/<!-- BEGIN-GENERATED: list-invocable-agents -->([\s\S]*?)<!-- END-GENERATED: list-invocable-agents -->/);
assert.ok(section, "Missing agent registry markers in src/agents/README.md");
assert.ok(section[1].trim() === generated, "Stale agent registry. Run node scripts/list-invocable-agents.mjs --write");
console.log("PASS: agent registry matches source frontmatter");
