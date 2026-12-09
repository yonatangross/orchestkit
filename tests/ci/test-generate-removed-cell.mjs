#!/usr/bin/env node
// scripts/generate-removed.mjs writes table cells into src/REMOVED.md, and a cell comes from a file name,
// a hook event or a replacement note. cell() must escape a backslash before it escapes the pipe: with the
// pipe alone, a cell holding "\|" keeps its backslash, and the pair reads back as an escaped backslash
// followed by a live column separator (CodeQL js/incomplete-sanitization, alert 469).
//
// cell() lives in scripts/lib/markdown-cell.mjs, which scripts/generate-removed.mjs imports, so this test and
// the generator run the same function (by construction, one module).
import assert from "node:assert/strict";
import { cell } from "../../scripts/lib/markdown-cell.mjs";

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${name}\n  ${String(error.message).split("\n").join("\n  ")}`);
  }
}

check("plain text is unchanged", () => assert.equal(cell("plain-name"), "plain-name"));
check("a pipe is escaped", () => assert.equal(cell("a|b"), "a\\|b"));
check("a backslash is escaped", () => assert.equal(cell("a\\b"), "a\\\\b"));
check("a backslash then a pipe: both are escaped, none is left to pair with the next", () => {
  assert.equal(cell("a\\|b"), "a\\\\\\|b");
});
check("a cell that ends in a backslash cannot swallow the separator", () => {
  assert.equal(cell("trailing\\"), "trailing\\\\");
});
check("a non-string is converted first", () => assert.equal(cell(42), "42"));
check("every pipe and every backslash, not only the first", () => {
  assert.equal(cell("a|b|c\\d\\e"), "a\\|b\\|c\\\\d\\\\e");
});

console.log(`\n${failed === 0 ? "all" : "not all"} cell() checks passed (${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
