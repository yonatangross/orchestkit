#!/usr/bin/env node
/**
 * The release notes gate. The newest CHANGELOG.md version must have reviewed
 * notes when it is a major or minor release; a patch may ship with titles only
 * but any notes file it has is held to the same rules.
 *
 *   node scripts/ci/check-release-notes.mjs [version]
 *
 * Exit 0 pass, 1 broken, 2 could not check (never a silent pass).
 * Notes land on main in a normal PR before the release PR, because the release
 * PR may only change release-owned paths (release-please.yml ALLOWED list).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseChangelogSection } from "../release-notes-draft.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const IMPACTS = new Set(["breaking", "notice", "compat", "hood"]);
const DASH = /[—–]|\s--\s/;

export function releaseKind(version) {
  const m = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return "patch";
  if (m[2] === "0" && m[3] === "0") return "major";
  return m[3] === "0" ? "minor" : "patch";
}

const blank = (v) => typeof v !== "string" || v.trim() === "";

function textLeaves(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((n) => textLeaves(n, out));
  else if (node && typeof node === "object") Object.values(node).forEach((n) => textLeaves(n, out));
  return out;
}

/** Pure check: returns the list of problems, empty when the notes are good. */
export function checkNotes({ version, changelogMd, notes }) {
  const problems = [];
  const kind = releaseKind(version);
  const section = parseChangelogSection(changelogMd, version);
  if (!section) return [`CHANGELOG.md has no section for ${version}`];
  if (notes === null) {
    return kind === "patch" ? [] : [`${kind} release ${version} has no release-notes/v${version}.json`];
  }
  if (notes.version !== version) problems.push(`notes say version ${notes.version}, expected ${version}`);
  if (notes.reviewed !== true) problems.push("notes are not reviewed (reviewed must be true)");
  if (!("measured" in notes)) problems.push('the "measured" slot is missing (null is fine)');
  const entries = notes.entries ?? {};
  const prs = new Set(section.items.map((i) => i.pr).filter(Boolean));
  for (const pr of prs) if (!entries[pr]) problems.push(`#${pr} is in the changelog but has no entry`);
  for (const pr of Object.keys(entries)) if (!prs.has(pr)) problems.push(`entry #${pr} is not in the changelog for ${version}`);
  if (notes.lead != null && !entries[notes.lead]) problems.push(`lead #${notes.lead} is not an entry`);
  for (const [pr, e] of Object.entries(entries)) {
    if (!IMPACTS.has(e.impact)) problems.push(`#${pr} has impact "${e.impact}"`);
    if (e.impact === "notice" || e.impact === "compat") {
      if (blank(e.note)) problems.push(`#${pr} (${e.impact}) needs a note`);
      if (blank(e.do)) problems.push(`#${pr} (${e.impact}) needs a "do" line (use "Nothing." when there is none)`);
    }
  }
  if (section.breaking.length) {
    const b = notes.breaking ?? [];
    if (b.length === 0) problems.push("the changelog has a BREAKING CHANGES block but the notes have no breaking item");
    for (const item of b) {
      for (const k of ["what", "do", "check"]) if (blank(item[k])) problems.push(`breaking item is missing "${k}"`);
    }
  }
  if (kind === "major") {
    if ((notes.summary ?? []).length !== 3) problems.push("a major release needs a three line summary");
    const hooks = (notes.counts?.metrics ?? []).find((m) => m.key === "hooks");
    if (!hooks || hooks.status !== "measured" || hooks.before == null || hooks.after == null) {
      problems.push("a major release needs measured counts, including hooks");
    }
  }
  for (const t of textLeaves(notes)) {
    if (DASH.test(t)) problems.push(`a dash or double hyphen in prose: "${t.slice(0, 40)}"`);
  }
  return problems;
}

function main(argv) {
  let md;
  try {
    md = readFileSync(join(ROOT, "CHANGELOG.md"), "utf-8");
  } catch (e) {
    console.error(`could not read CHANGELOG.md: ${e.message}`);
    return 2;
  }
  const version = argv[2] ?? md.match(/^## \[(\d+\.\d+\.\d+[^\]]*)\]/m)?.[1];
  if (!version) {
    console.error("could not find a version in CHANGELOG.md");
    return 2;
  }
  const file = join(ROOT, "release-notes", `v${version}.json`);
  let notes = null;
  if (existsSync(file)) {
    try {
      notes = JSON.parse(readFileSync(file, "utf-8"));
    } catch (e) {
      console.error(`release-notes/v${version}.json is not valid JSON: ${e.message}`);
      return 1;
    }
  }
  const problems = checkNotes({ version, changelogMd: md, notes });
  if (problems.length) {
    console.error(`release notes check FAILED for ${version}:`);
    for (const p of problems) console.error(`  - ${p}`);
    return 1;
  }
  console.log(`release notes check passed for ${version} (${releaseKind(version)}${notes ? ", notes reviewed" : ", titles only"})`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv));
}
