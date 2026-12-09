#!/usr/bin/env node
// Reads a CodeQL SARIF report and the touched-file list for scripts/ci-parity.sh.
// Usage: node scripts/ci-parity/sarif-touched.mjs REPORT.sarif TOUCHED.txt [--lines FILE]
//   --lines FILE  tab-separated "path<TAB>first<TAB>last" rows, the lines the lane changed (1-based, inclusive).
//                 With it, a result in a touched file blocks only on one of those lines, as GitHub shows a pull
//                 request only the alerts on its own lines; the others are counted as pre-existing.
//                 Without it every result in a touched file blocks.
// SARIF artifact URIs are percent-encoded ("my%20file.ts"); the touched list holds raw paths, so a URI is
// decoded before it is looked up (a path with a space or a non-ASCII byte was missed, and the run passed).
// Output: one "FILE:LINE: RULE: MESSAGE" per blocking result, then one summary line with the counts (results in
// total, results in touched files, rules the run knew, and with --lines the pre-existing ones).
// Exit: 0 nothing blocking, 1 at least one result blocks, 2 the report is unreadable or is not a CodeQL run
// (no run in it, or its tool is not CodeQL): a report that proves nothing ran is never a pass.

import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const positional = [];
let linesPath = "";
for (let i = 0; i < argv.length; i++) {
	if (argv[i] === "--lines") linesPath = argv[++i] ?? "";
	else positional.push(argv[i]);
}
const [reportPath, touchedPath] = positional;
if (!reportPath || !touchedPath) {
	console.error("sarif-touched: usage: REPORT.sarif TOUCHED.txt [--lines FILE]");
	process.exit(2);
}

let report;
let touched;
/** @type {Map<string, Array<[number, number]>> | null} */
let changed = null;
try {
	report = JSON.parse(readFileSync(reportPath, "utf8"));
	touched = new Set(readFileSync(touchedPath, "utf8").split("\n").filter(Boolean));
	if (linesPath) {
		changed = new Map();
		for (const row of readFileSync(linesPath, "utf8").split("\n")) {
			if (!row) continue;
			const [p, a, b] = row.split("\t");
			if (!changed.has(p)) changed.set(p, []);
			changed.get(p).push([Number(a), Number(b)]);
		}
	}
} catch (e) {
	console.error(`sarif-touched: cannot read the inputs: ${e.message}`);
	process.exit(2);
}

const runs = Array.isArray(report.runs) ? report.runs : [];
const codeqlRuns = runs.filter((r) => /codeql/i.test(r?.tool?.driver?.name ?? ""));
if (codeqlRuns.length === 0) {
	console.error(`sarif-touched: the report holds ${runs.length} run(s), none by CodeQL`);
	process.exit(2);
}

function decode(uri) {
	const raw = uri.replace(/^file:\/\//, "");
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

let total = 0;
let rules = 0;
let inTouched = 0;
let pre = 0;
const hits = [];
for (const run of codeqlRuns) {
	rules += (run.tool.driver.rules ?? []).length;
	for (const res of run.results ?? []) {
		total++;
		const loc = res.locations?.[0]?.physicalLocation;
		const uri = decode(loc?.artifactLocation?.uri ?? "");
		if (!touched.has(uri)) continue;
		inTouched++;
		const line = loc?.region?.startLine ?? 0;
		if (changed !== null && !(changed.get(uri) ?? []).some(([a, b]) => line >= a && line <= b)) {
			pre++;
			continue;
		}
		hits.push(`${uri}:${line || "?"}: ${res.ruleId ?? "?"}: ${res.message?.text ?? ""}`);
	}
}
for (const h of hits) console.log(h);
console.log(
	`codeql: ${total} result(s) in total, ${inTouched} in the touched files, ${rules} rule(s) in the run` + (changed !== null ? `, ${pre} pre-existing, not blocking` : ""),
);
process.exit(hits.length > 0 ? 1 : 0);
