#!/usr/bin/env node
// Proxy for two message kinds of CodeQL's js/bad-tag-filter, for scripts/ci-parity.sh when the CodeQL
// CLI is not installed. It is NOT CodeQL and says so in its output: it reads source as tokens (comments,
// strings and template text are skipped, never read as a regex), but it knows nothing of how a pattern is
// used, so it misses a pattern built from parts and every other CodeQL rule.
//
// What it flags, in a regex literal (or RegExp("...") string) that works as a GENERAL script-tag filter:
//   1. no i flag: "does not match upper case <SCRIPT> tags"                     (CodeQL alert 470)
//   2. an end tag the pattern closes right after the name, with nothing allowed before the >:
//      "does not match script end tags like </script\t\n bar>"                  (CodeQL alert 471)
// A pattern like /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi passes both (the form on main).
//
// What it leaves alone, on purpose:
//   - comments, strings and template text (the Opus HOLD on 20e9a80e: JSDoc prose gave exit 1)
//   - a regex for ONE specific tag, an opening tag with a literal attribute such as
//     /<script src="https:\/\/unpkg\.com\/...[^"]+"><\/script>/ (render-playground.mjs:320, which CodeQL
//     has never alerted on). It is counted as "specific-tag skipped", not dropped silently.
//   - a finding on a line the lane did not change. With --lines it is printed as pre-existing and does not
//     block, as GitHub shows a pull request only the alerts on its own lines. Without --lines every line counts.
//
// Usage: node scripts/ci-parity/bad-tag-filter.mjs [--root DIR] [--lines FILE] FILE...
//   --lines FILE   tab-separated "path<TAB>first<TAB>last" rows, the lines the lane changed (1-based, inclusive);
//                  a touched file with no row has no changed line
// Output: one "FILE:LINE: bad-tag-filter: MESSAGE" per blocking finding, "FILE:LINE: bad-tag-filter
// (pre-existing, not blocking): MESSAGE" per other one, then one summary line with the counts (files read,
// script-tag regexes checked, findings, specific-tag regexes skipped, pre-existing). A count that stays zero
// for a run that was asked to read files is printed as it is, never hidden.
// Exit: 0 no blocking finding, 1 at least one, 2 a file or the lines file could not be read, or no file was given.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
let root = process.cwd();
let linesPath = "";
const files = [];
for (let i = 0; i < args.length; i++) {
	if (args[i] === "--root") root = resolve(args[++i] ?? ".");
	else if (args[i] === "--lines") linesPath = args[++i] ?? "";
	else files.push(args[i]);
}
if (files.length === 0) {
	console.error("bad-tag-filter: no file given");
	process.exit(2);
}

/** @type {Map<string, Array<[number, number]>> | null} */
let changed = null;
if (linesPath) {
	changed = new Map();
	try {
		for (const row of readFileSync(linesPath, "utf8").split("\n")) {
			if (!row) continue;
			const [p, a, b] = row.split("\t");
			if (!changed.has(p)) changed.set(p, []);
			changed.get(p).push([Number(a), Number(b)]);
		}
	} catch (e) {
		console.error(`bad-tag-filter: cannot read the lines file ${linesPath}: ${e.message}`);
		process.exit(2);
	}
}
const onChangedLine = (file, line) => changed === null || (changed.get(file) ?? []).some(([a, b]) => line >= a && line <= b);

const KEYWORD_BEFORE_REGEX = new Set(["return", "typeof", "case", "of", "in", "delete", "void", "throw", "new", "yield", "await", "else", "do", "instanceof"]);
const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;
const REGEXP_CTOR_ARGS = /^\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1\s*(?:,\s*(["'`])([a-z]*)\3)?/;

/** Regex literals and RegExp("...") string patterns of a source text, with their line, skipping comments and strings. */
function regexes(text) {
	const out = [];
	const n = text.length;
	let i = 0;
	let line = 1;
	let prevValue = false; // the previous token ends an expression, so a following / is a division
	let inTemplate = false;
	const braces = []; // "b" for { in code, "t" for ${ in a template
	while (i < n) {
		const c = text[i];
		const d = text[i + 1];
		if (inTemplate) {
			if (c === "\\") {
				if (d === "\n") line++;
				i += 2;
				continue;
			}
			if (c === "\n") line++;
			if (c === "`") {
				inTemplate = false;
				prevValue = true;
			} else if (c === "$" && d === "{") {
				braces.push("t");
				inTemplate = false;
				prevValue = false;
				i++;
			}
			i++;
			continue;
		}
		if (c === "\n") {
			line++;
			i++;
			continue;
		}
		if (c === " " || c === "\t" || c === "\r") {
			i++;
			continue;
		}
		if (c === "/" && d === "/") {
			while (i < n && text[i] !== "\n") i++;
			continue;
		}
		if (c === "/" && d === "*") {
			i += 2;
			while (i < n && !(text[i] === "*" && text[i + 1] === "/")) {
				if (text[i] === "\n") line++;
				i++;
			}
			i += 2;
			continue;
		}
		if (c === '"' || c === "'") {
			i++;
			while (i < n && text[i] !== c && text[i] !== "\n") {
				if (text[i] === "\\") {
					if (text[i + 1] === "\n") line++;
					i++;
				}
				i++;
			}
			i++;
			prevValue = true;
			continue;
		}
		if (c === "`") {
			inTemplate = true;
			i++;
			continue;
		}
		if (c === "{") {
			braces.push("b");
			i++;
			prevValue = false;
			continue;
		}
		if (c === "}") {
			const top = braces.pop();
			i++;
			if (top === "t") inTemplate = true;
			else prevValue = false;
			continue;
		}
		if (c === "/") {
			if (!prevValue) {
				const lit = readRegexLiteral(text, i);
				if (lit) {
					out.push({ line, body: lit.body, flags: lit.flags });
					i = lit.end;
					prevValue = true;
					continue;
				}
			}
			i++;
			prevValue = false;
			continue;
		}
		if (IDENT_START.test(c)) {
			let j = i + 1;
			while (j < n && IDENT_PART.test(text[j])) j++;
			const word = text.slice(i, j);
			if (word === "RegExp") {
				const m = REGEXP_CTOR_ARGS.exec(text.slice(j, j + 600));
				if (m) out.push({ line, body: m[2].replace(/\\\\/g, "\\"), flags: m[4] ?? "" });
			}
			prevValue = !KEYWORD_BEFORE_REGEX.has(word);
			i = j;
			continue;
		}
		if (c >= "0" && c <= "9") {
			let j = i + 1;
			while (j < n && /[0-9A-Za-z_.]/.test(text[j])) j++;
			i = j;
			prevValue = true;
			continue;
		}
		prevValue = c === ")" || c === "]";
		i++;
	}
	return out;
}

/** The regex literal that starts at text[start] === "/", or null when it is not one (no closing / on the line). */
function readRegexLiteral(text, start) {
	const n = text.length;
	let j = start + 1;
	let inClass = false;
	while (j < n) {
		const ch = text[j];
		if (ch === "\n") return null;
		if (ch === "\\") {
			j += 2;
			continue;
		}
		if (inClass) {
			if (ch === "]") inClass = false;
		} else if (ch === "[") {
			inClass = true;
		} else if (ch === "/") {
			break;
		}
		j++;
	}
	if (j >= n || j === start + 1) return null;
	let k = j + 1;
	while (k < n && /[a-z]/.test(text[k])) k++;
	return { body: text.slice(start + 1, j), flags: text.slice(j + 1, k), end: k };
}

const END_TAG_CLOSED_EARLY = /<\\?\/script(?:\\s\*)?>/;
const AN_END_TAG = /<\\?\/script/i;
const AN_OPEN_TAG = /<script/i;

/** null: not a script-tag regex. {specific: true}: one specific tag. else {messages}: what a general filter gets wrong. */
function classify(body, flags) {
	const hasOpen = AN_OPEN_TAG.test(body);
	if (!hasOpen && !AN_END_TAG.test(body)) return null;
	if (hasOpen) {
		const after = body.slice(body.search(AN_OPEN_TAG) + "<script".length);
		if (/^(?: |\\ )[A-Za-z]/.test(after)) return { specific: true };
	}
	const messages = [];
	if (!flags.includes("i")) messages.push("this regular expression does not match upper case <SCRIPT> tags (no i flag)");
	if (END_TAG_CLOSED_EARLY.test(body)) messages.push("this regular expression does not match script end tags like </script\\t\\n bar>");
	return { messages };
}

let filesRead = 0;
let checked = 0;
let skippedSpecific = 0;
let blocking = 0;
let pre = 0;
const report = [];

for (const file of files) {
	let text;
	try {
		text = readFileSync(resolve(root, file), "utf8");
	} catch (e) {
		console.error(`bad-tag-filter: cannot read ${file}: ${e.message}`);
		process.exit(2);
	}
	filesRead++;
	for (const { line, body, flags } of regexes(text)) {
		const verdict = classify(body, flags);
		if (verdict === null) continue;
		if (verdict.specific) {
			skippedSpecific++;
			continue;
		}
		checked++;
		for (const message of verdict.messages) {
			if (onChangedLine(file, line)) {
				blocking++;
				report.push(`${file}:${line}: bad-tag-filter: ${message}`);
			} else {
				pre++;
				report.push(`${file}:${line}: bad-tag-filter (pre-existing, not blocking): ${message}`);
			}
		}
	}
}

for (const r of report) console.log(r);
console.log(
	`bad-tag-filter (proxy, not CodeQL): ${filesRead} file(s) read, ${checked} script-tag regex(es) checked, ${blocking} finding(s), ${skippedSpecific} specific-tag regex(es) skipped, ${pre} pre-existing not blocking`,
);
process.exit(blocking > 0 ? 1 : 0);
