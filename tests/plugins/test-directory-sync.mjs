// Run the real sync offline. A missing rewrite must fail before a cache write.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const vendor = "vendor/vercel-skills";
const mapping = JSON.parse(readFileSync(vendor + "/mapping.json"));
const manifest = JSON.parse(readFileSync(vendor + "/manifest.json"));
const refs = mapping.refs.filter(r => /^upstream-(sandbox|github|google|vercel)\.md$/.test(r.ref_filename));
assert.equal(refs.length, 4);
function checkHash(root, ref, hashes) {
  const file = join(root, "src/skills", ref.target_skill, "references", ref.ref_filename);
  const text = readFileSync(file, "utf8");
  const body = text.slice(text.indexOf("\n\n") + 2);
  const hash = createHash("sha256").update(body).digest("hex");
  assert.equal(text.split("\n")[1], `<!-- Hash: ${hash} -->`, file);
  assert.equal(hashes[ref.target_skill + "/" + ref.ref_filename], hash);
  return body;
}
for (const ref of refs) checkHash(".", ref, manifest.content_hashes);

const root = mkdtempSync(join(tmpdir(), "ork-sync-"));
try {
  mkdirSync(join(root, vendor), { recursive: true });
  mkdirSync(join(root, "scripts"));
  for (const name of ["sync-vercel-skills.sh", "rewrite-vercel-examples.mjs"]) {
    copyFileSync("scripts/" + name, join(root, "scripts", name));
  }
  const github = refs.find(r => r.ref_filename === "upstream-github.md");
  writeFileSync(join(root, vendor, "mapping.json"), JSON.stringify({ refs: [github] }));
  writeFileSync(join(root, "curl"), "#!/bin/sh\ncat fixture\n", { mode: 0o755 });
  const sync = () => spawnSync("bash", ["scripts/sync-vercel-skills.sh"], {
    cwd: root, env: { ...process.env, PATH: root + ":" + process.env.PATH }, encoding: "utf8",
  });
  const fixture = 'TOKEN="test_token_admin"\nclientSecret: process.env.GITHUB_CLIENT_SECRET,\n' +
    'curl localhost -H "Authorization: Bearer $TOKEN"\n'.repeat(34);
  writeFileSync(join(root, "fixture"), fixture);
  const first = sync();
  assert.equal(first.status, 0, first.stderr);
  const hashes = JSON.parse(readFileSync(join(root, vendor, "manifest.json"))).content_hashes;
  const body = checkHash(root, github, hashes);
  assert.match(body, /Bearer test_token_admin/);
  assert.doesNotMatch(body, /\$TOKEN|process\.env/);
  writeFileSync(join(root, "fixture"), fixture.replace("$TOKEN", "$OTHER_TOKEN"));
  const changed = sync();
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /Review upstream credentials/);
  assert.equal(checkHash(root, github, hashes), body);
  console.log("PASS: four cached hashes, offline sync, drift rejection and cache preservation");
} finally {
  rmSync(root, { recursive: true, force: true });
}
