#!/usr/bin/env node
/**
 * site-link-audit.yml step arms (PR #5605 review).
 *
 * The Crawl step ran under the runner's `bash -e`, so a crawler exit 1 (broken
 * links) aborted the step before `exit_code` was written and no report issue
 * was filed. And a clean crawl of a PREVIEW marked the PRODUCTION audit issue
 * clean.
 *
 * The Crawl step body is lifted LIVE from the workflow YAML and run under
 * `bash -e` with a PATH shim for node. ORK_SITE_LINK_WF points the test at
 * another copy of the workflow (used to show the arms red on the old file).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WF = process.env.ORK_SITE_LINK_WF || path.join(ROOT, ".github/workflows/site-link-audit.yml");
const lines = readFileSync(WF, "utf8").split("\n");

let passed = 0;
let failed = 0;
const check = (ok, name) => {
	console.log(`  ${ok ? "PASS" : "FAIL"}: ${name}`);
	if (ok) passed++;
	else failed++;
};

/** Lines of one step, from its `- name:` to the next one. */
function step(name) {
	const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
	if (start < 0) return [];
	const end = lines.findIndex((l, i) => i > start && l.trim().startsWith("- name: "));
	return lines.slice(start, end < 0 ? lines.length : end);
}

function runBody(name) {
	const s = step(name);
	const at = s.findIndex((l) => l.trim() === "run: |");
	if (at < 0) return "";
	const indent = s[at].indexOf("run:") + 2;
	return s.slice(at + 1).map((l) => l.slice(indent)).join("\n");
}

const work = mkdtempSync(path.join(tmpdir(), "ork-sla-"));
try {
	const report = path.join(work, "site-links.txt");
	const body = runBody("Crawl").replaceAll("/tmp/site-links.txt", report);
	check(body.includes("check-site-links.mjs"), "lifted the Crawl step body");

	const script = path.join(work, "crawl.sh");
	writeFileSync(script, body);
	const shim = path.join(work, "node");
	writeFileSync(shim, '#!/bin/sh\necho "shim line (exit $SHIM_RC)"\nexit "$SHIM_RC"\n');
	chmodSync(shim, 0o755);

	const crawl = (code, base) => {
		const output = path.join(work, "output");
		const summary = path.join(work, "summary");
		writeFileSync(output, "");
		writeFileSync(summary, "");
		const r = spawnSync("bash", ["-e", script], {
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${work}${path.delimiter}${process.env.PATH}`,
				SHIM_RC: String(code),
				SITE_BASE_URL: base,
				GITHUB_OUTPUT: output,
				GITHUB_STEP_SUMMARY: summary,
			},
		});
		return {
			rc: r.status,
			log: `${r.stdout}${r.stderr}`,
			out: readFileSync(output, "utf8").split("\n").filter(Boolean),
			summary: readFileSync(summary, "utf8"),
		};
	};

	const PROD = "https://orchestkit.dev";

	let r = crawl(0, PROD);
	check(r.rc === 0 && r.out.includes("exit_code=0") && r.out.includes("production=true"), "clean production crawl: step 0, exit_code=0, production=true");

	r = crawl(1, PROD);
	check(r.rc === 0 && r.out.includes("exit_code=1") && r.out.includes("production=true"), `broken links: step stays 0 and records exit_code=1 (rc=${r.rc}, output=${r.out.join(" ")})`);

	check(crawl(1, `${PROD}/`).out.includes("production=true"), "a trailing slash is still production");

	r = crawl(0, "https://preview.example.test");
	check(r.rc === 0 && r.out.includes("production=false") && r.summary.includes("shim line"), "preview crawl: production=false, result goes to the job summary");

	for (const code of [2, 134]) {
		r = crawl(code, PROD);
		check(r.rc === code && r.log.includes("shim line"), `crawler exit ${code} fails the step with the same code (rc=${r.rc})`);
	}

	for (const name of ["Update or create report issue", "Mark report issue clean"]) {
		const cond = step(name).find((l) => l.trim().startsWith("if:")) ?? "";
		check(cond.includes("steps.crawl.outputs.production == 'true'"), `'${name}' runs for a production crawl only`);
	}
} finally {
	rmSync(work, { recursive: true, force: true });
}

console.log(`\npassed=${passed} failed=${failed}`);
process.exit(failed ? 1 : 0);
