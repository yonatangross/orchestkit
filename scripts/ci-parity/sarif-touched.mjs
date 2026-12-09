#!/usr/bin/env node
// Reads a CodeQL SARIF report and the touched-file list for scripts/ci-parity.sh.
// Usage: node scripts/ci-parity/sarif-touched.mjs REPORT.sarif TOUCHED.txt
// Output: one "FILE:LINE: RULE: MESSAGE" per result in a touched file, then one summary line with the
// counts (results in total, results in touched files, rules the run knew).
// Exit: 0 no result in a touched file, 1 at least one, 2 the report is unreadable or is not a CodeQL run
// (no run in it, or its tool is not CodeQL): a report that proves nothing ran is never a pass.

import { readFileSync } from "node:fs";

const [reportPath, touchedPath] = process.argv.slice(2);
if (!reportPath || !touchedPath) {
	console.error("sarif-touched: usage: REPORT.sarif TOUCHED.txt");
	process.exit(2);
}

let report;
let touched;
try {
	report = JSON.parse(readFileSync(reportPath, "utf8"));
	touched = new Set(readFileSync(touchedPath, "utf8").split("\n").filter(Boolean));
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

let total = 0;
let rules = 0;
const hits = [];
for (const run of codeqlRuns) {
	rules += (run.tool.driver.rules ?? []).length;
	for (const res of run.results ?? []) {
		total++;
		const loc = res.locations?.[0]?.physicalLocation;
		const uri = (loc?.artifactLocation?.uri ?? "").replace(/^file:\/\//, "");
		if (touched.has(uri)) {
			hits.push(`${uri}:${loc?.region?.startLine ?? "?"}: ${res.ruleId ?? "?"}: ${res.message?.text ?? ""}`);
		}
	}
}
for (const h of hits) console.log(h);
console.log(`codeql: ${total} result(s) in total, ${hits.length} in the touched files, ${rules} rule(s) in the run`);
process.exit(hits.length > 0 ? 1 : 0);
