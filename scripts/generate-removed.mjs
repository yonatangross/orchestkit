#!/usr/bin/env node
/**
 * generate-removed.mjs: write the list of skills, agents, workflows and hook
 * events that left the ork plugin between two release tags.
 *
 * Why: a major version removes things, and the plugin folder itself carried no
 * note of it, so the only way to learn what went away was to diff two plugin
 * cache folders (#5681). This reads the committed plugins/ork tree at both
 * tags, so the list is a fact of the repo, not a hand-kept list.
 *
 * Usage (the next major is the same command with two other tags):
 *   node scripts/generate-removed.mjs --from v10.24.5 --to v11.0.0
 *   node scripts/generate-removed.mjs --from v11.0.0 --to v12.0.0 --version 12.0.0
 *   node scripts/generate-removed.mjs --check     # exit 1 if src/REMOVED.md is stale
 *
 * Output: src/REMOVED.md. scripts/build-plugins.sh copies it to
 * plugins/ork/REMOVED.md, so it ships with the plugin.
 *
 * Each row names the pull request that removed it (the first commit between the
 * tags where the path or event is gone). The replacement column comes from
 * scripts/removed-replacements.json and says "none stated" when that file has
 * no entry: this script never guesses a replacement.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "src", "REMOVED.md");
const REPLACEMENTS = join(ROOT, "scripts", "removed-replacements.json");
const PLUGIN = "plugins/ork";

const DEFAULT_FROM = "v10.24.5";
const DEFAULT_TO = "v11.0.0";

function arg(name, fallback) {
	const i = process.argv.indexOf(`--${name}`);
	return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function git(...args) {
	return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}

function tryGit(...args) {
	try {
		return git(...args);
	} catch {
		return "";
	}
}

function lines(text) {
	return text ? text.split("\n").filter(Boolean) : [];
}

function names(tag, dir, { dirsOnly = false } = {}) {
	const out = lines(tryGit("ls-tree", ...(dirsOnly ? ["-d"] : []), "--name-only", tag, `${PLUGIN}/${dir}/`));
	return out.map((p) => p.split("/").pop()).sort();
}

function hookEvents(tag) {
	const raw = tryGit("show", `${tag}:${PLUGIN}/hooks/hooks.json`);
	if (!raw) return [];
	return Object.keys(JSON.parse(raw).hooks ?? {}).sort();
}

const PR_RE = /\(#(\d+)\)/;

function prOf(subject) {
	const m = PR_RE.exec(subject || "");
	return m ? `#${m[1]}` : "";
}

/** The pull request whose commit deleted a path between the tags, or "not found". */
function removedBy(range, path) {
	const subject = tryGit("log", "--diff-filter=D", "--format=%s", "-n", "1", range, "--", path);
	return prOf(subject) || "not found";
}

/** The pull request whose commit first dropped a hook event from hooks.json, or "not found". */
function eventRemovedBy(range, event) {
	const file = `${PLUGIN}/hooks/hooks.json`;
	const commits = lines(tryGit("log", "--reverse", "--format=%H\t%s", range, "--", file));
	for (const row of commits) {
		const [hash, subject] = row.split("\t");
		const raw = tryGit("show", `${hash}:${file}`);
		if (!raw) continue;
		if (!(event in (JSON.parse(raw).hooks ?? {}))) return prOf(subject) || "not found";
	}
	return "not found";
}

function loadReplacements() {
	if (!existsSync(REPLACEMENTS)) return { skills: {}, agents: {}, workflows: {}, hookEvents: {}, notes: [] };
	return JSON.parse(readFileSync(REPLACEMENTS, "utf8"));
}

// A backslash is escaped first, so a cell holding "\|" cannot leave a live column separator (CodeQL js/incomplete-sanitization).
function cell(text) {
	return String(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

function table(title, head, rows) {
	if (rows.length === 0) return [`## ${title}`, "", "None.", ""];
	return [
		`## ${title}`,
		"",
		`| ${head} | Removed in | Replacement |`,
		"|---|---|---|",
		...rows.map((r) => `| ${cell(r[0])} | ${cell(r[1])} | ${cell(r[2])} |`),
		"",
	];
}

function build({ from, to, version }) {
	const range = `${from}..${to}`;
	const rep = loadReplacements();
	const repFor = (kind, key) => rep[kind]?.[key] ?? "none stated";

	const sets = {
		skills: [names(from, "skills", { dirsOnly: true }), names(to, "skills", { dirsOnly: true })],
		agents: [names(from, "agents"), names(to, "agents")],
		workflows: [names(from, "workflows"), names(to, "workflows")],
		hookEvents: [hookEvents(from), hookEvents(to)],
	};
	const removed = {};
	const added = {};
	for (const [k, [a, b]] of Object.entries(sets)) {
		removed[k] = a.filter((x) => !b.includes(x));
		added[k] = b.filter((x) => !a.includes(x));
	}

	const strip = (f) => f.replace(/\.(md|js)$/, "");
	const label = { skills: "skills", agents: "agents", workflows: "workflows", hookEvents: "hook events" };
	const count = (k) => `${sets[k][0].length} to ${sets[k][1].length} (${removed[k].length} removed, ${added[k].length} added)`;

	const out = [
		`# Removed in ${version}`,
		"",
		`What left the \`ork\` plugin between ${from} and ${to}, read from the committed \`plugins/ork\` tree at both tags.`,
		"Generated by `scripts/generate-removed.mjs`. Do not edit by hand: change `scripts/removed-replacements.json` and run the script again.",
		"",
		"| Kind | " + from + " to " + to + " |",
		"|---|---|",
		...Object.keys(label).map((k) => `| ${label[k]} | ${count(k)} |`),
		"",
		...table(
			"Skills",
			"Skill",
			removed.skills.map((n) => [n, removedBy(range, `${PLUGIN}/skills/${n}`), repFor("skills", n)]),
		),
		...table(
			"Agents",
			"Agent",
			removed.agents.map((f) => [strip(f), removedBy(range, `${PLUGIN}/agents/${f}`), repFor("agents", strip(f))]),
		),
		...table(
			"Workflows",
			"Workflow",
			removed.workflows.map((f) => [f, removedBy(range, `${PLUGIN}/workflows/${f}`), repFor("workflows", strip(f))]),
		),
		...table(
			"Hook events",
			"Hook event",
			removed.hookEvents.map((e) => [e, eventRemovedBy(range, e), repFor("hookEvents", e)]),
		),
	];

	if ((rep.notes ?? []).length > 0) {
		out.push("## Notes", "", ...rep.notes.map((n) => `- ${n}`), "");
	}

	const addedLine = (k) => (added[k].length ? added[k].map(strip).join(", ") : "none");
	out.push(
		"## Added in the same range",
		"",
		`- Skills: ${addedLine("skills")}`,
		`- Agents: ${addedLine("agents")}`,
		`- Workflows: ${addedLine("workflows")}`,
		`- Hook events: ${addedLine("hookEvents")}`,
		"",
	);
	return out.join("\n");
}

const from = arg("from", DEFAULT_FROM);
const to = arg("to", DEFAULT_TO);
const version = arg("version", to.replace(/^v/, ""));

for (const tag of [from, to]) {
	if (!tryGit("rev-parse", "--verify", `${tag}^{commit}`)) {
		console.error(`generate-removed: tag ${tag} is not in this clone (run: git fetch --tags)`);
		process.exit(process.argv.includes("--check") ? 0 : 2);
	}
}

const text = build({ from, to, version });

if (process.argv.includes("--check")) {
	const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
	if (current !== text) {
		console.error(`generate-removed: src/REMOVED.md is stale for ${from}..${to}; run node scripts/generate-removed.mjs`);
		process.exit(1);
	}
	console.log(`generate-removed: OK (${from}..${to})`);
} else {
	writeFileSync(OUT, text);
	console.log(`generate-removed: wrote ${OUT} (${from}..${to})`);
}
