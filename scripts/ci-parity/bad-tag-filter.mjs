#!/usr/bin/env node
// Proxy for two message kinds of CodeQL's js/bad-tag-filter, for scripts/ci-parity.sh when the CodeQL
// CLI is not installed. It is NOT CodeQL and says so in its output: it reads one line at a time, so it
// misses a regex split over lines, a pattern built from parts, and every other CodeQL rule.
//
// What it flags, in a regex literal (or RegExp("...") string) that names a <script tag:
//   1. no i flag: "does not match upper case <SCRIPT> tags"                     (CodeQL alert 470)
//   2. an end tag the pattern closes right after the name, with nothing allowed before the >:
//      "does not match script end tags like </script\t\n bar>"                  (CodeQL alert 471)
// A pattern like /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi passes both (the form on main).
//
// Usage: node scripts/ci-parity/bad-tag-filter.mjs [--root DIR] FILE...
// Output: one "FILE:LINE: bad-tag-filter: MESSAGE" per finding, then one summary line with the counts
// (files read, regexes that name a script tag, findings). A count that stays zero for a run that was
// asked to read files is printed as it is, never hidden.
// Exit: 0 no finding, 1 at least one finding, 2 a file could not be read or no file was given.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
let root = process.cwd();
const files = [];
for (let i = 0; i < args.length; i++) {
	if (args[i] === "--root") root = resolve(args[++i] ?? ".");
	else files.push(args[i]);
}
if (files.length === 0) {
	console.error("bad-tag-filter: no file given");
	process.exit(2);
}

// A regex literal can only start after one of these (otherwise the slash is a division).
const BEFORE_REGEX = /(^|[(,=:[!&|?{};+]|\breturn|\btypeof|=>)\s*$/;
const REGEX_BODY = /\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+)\/([dgimsuvy]*)/g;
const SCRIPT_TAG = /<\\?\/?script/i;
// The end tag closed right after its name: </script> or </script\s*> and nothing else in between.
const END_TAG_CLOSED_EARLY = /<\\?\/script(?:\\s\*)?>/;

let filesRead = 0;
let tagRegexes = 0;
const findings = [];

function check(file, lineNo, body, flags) {
	if (!SCRIPT_TAG.test(body)) return;
	tagRegexes++;
	if (!flags.includes("i")) {
		findings.push(`${file}:${lineNo}: bad-tag-filter: this regular expression does not match upper case <SCRIPT> tags (no i flag)`);
	}
	if (END_TAG_CLOSED_EARLY.test(body)) {
		findings.push(`${file}:${lineNo}: bad-tag-filter: this regular expression does not match script end tags like </script\\t\\n bar>`);
	}
}

for (const file of files) {
	let text;
	try {
		text = readFileSync(resolve(root, file), "utf8");
	} catch (e) {
		console.error(`bad-tag-filter: cannot read ${file}: ${e.message}`);
		process.exit(2);
	}
	filesRead++;
	const lines = text.split("\n");
	for (let n = 0; n < lines.length; n++) {
		const line = lines[n];
		for (const m of line.matchAll(REGEX_BODY)) {
			if (!BEFORE_REGEX.test(line.slice(0, m.index))) continue;
			check(file, n + 1, m[1], m[2]);
		}
		// RegExp("...", "flags") with string literals
		for (const m of line.matchAll(/RegExp\(\s*(["'`])((?:\\.|(?!\1).)*)\1\s*(?:,\s*(["'`])([a-z]*)\3)?/g)) {
			check(file, n + 1, m[2], m[4] ?? "");
		}
	}
}

for (const f of findings) console.log(f);
console.log(`bad-tag-filter (proxy, not CodeQL): ${filesRead} file(s) read, ${tagRegexes} script-tag regex(es) checked, ${findings.length} finding(s)`);
process.exit(findings.length > 0 ? 1 : 0);
