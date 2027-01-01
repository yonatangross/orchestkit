#!/usr/bin/env node
/**
 * Seeds release-notes/v<version>.json from CHANGELOG.md, the pull request
 * bodies and the two git tags. The output is a DRAFT: `reviewed` is false, so
 * scripts/generate-changelog-data.js never publishes it. A person reads every
 * note, writes the "do" line, and flips `reviewed` to true in a normal PR to
 * main (the release PR itself may only change release-owned paths).
 *
 *   node scripts/release-notes-draft.mjs 11.0.0 [--prev v10.25.5] [--no-gh] [--write]
 *
 * Counts are measured from the git tags, never from a PR body.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// release-please section headings that read as plumbing. The reviewer owns the final call.
const HOOD_SECTIONS = /^(ci\/cd|miscellaneous|documentation|build system|tests?)$/i;

/** The section of CHANGELOG.md for one version: bullets plus the BREAKING block. */
export function parseChangelogSection(md, version) {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start === -1) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## ["));
  if (end === -1) end = lines.length;
  const breaking = [];
  const items = [];
  let inBreaking = false;
  let heading = "";
  for (const line of lines.slice(start + 1, end)) {
    const h = line.match(/^### (.+)$/);
    if (h) {
      heading = h[1].trim();
      inBreaking = /breaking/i.test(h[1]);
      continue;
    }
    const b = line.match(/^[-*] (.+)/);
    if (!b) continue;
    if (inBreaking) {
      breaking.push(b[1]);
      continue;
    }
    const pr = b[1].match(/\/(?:issues|pull)\/(\d+)\)/)?.[1] ?? null;
    const title = b[1]
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\(\s*\)/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    items.push({ raw: b[1], pr, title, heading });
  }
  return { breaking, items };
}

/** A starting guess. The reviewer owns the final call. */
export function guessImpact(item) {
  return HOOD_SECTIONS.test(item.heading ?? "") ? "hood" : "notice";
}

/** First paragraph under a "What", "Summary" or "What changed" heading, one line. */
export function seedNote(body) {
  if (!body) return "";
  const m = body.match(/^#{1,3}\s*(?:What changed|What|Summary)\s*\n+([\s\S]*?)(?:\n#{1,3}\s|\n*$)/im);
  const para = (m ? m[1] : body).split(/\n\s*\n/)[0] ?? "";
  const one = para.replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  return one.length > 240 ? `${one.slice(0, 237)}...` : one;
}

/** Counts at one git tag. `show(path)` returns a file's text at the tag, `ls(dir)` the entries. */
export function measureTag({ show, lsRecursive, ls }) {
  // Tags before 13.0.0 carry hooks; from 13.0.0 the folder is gone and the count is a real zero.
  const hooks = ls("src/hooks").includes("src/hooks/hooks.json") ? JSON.parse(show("src/hooks/hooks.json")).hooks : {};
  const hookCommands = Object.values(hooks).flat().reduce((n, g) => n + (g.hooks?.length ?? 0), 0);
  const skills = lsRecursive("src/skills").filter((p) => /^src\/skills\/[^/]+\/SKILL\.md$/.test(p)).length;
  const agents = ls("src/agents").filter((p) => /^src\/agents\/(?!README)[^/]+\.md$/i.test(p)).length;
  const plugins = JSON.parse(show(".claude-plugin/marketplace.json")).plugins.length;
  return { hooks: hookCommands, skills, agents, plugins };
}

function gitAt(tag) {
  const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf-8", maxBuffer: 1 << 26 });
  return {
    show: (p) => git("show", `${tag}:${p}`),
    lsRecursive: (d) => git("ls-tree", "-r", "--name-only", tag, `${d}/`).split("\n").filter(Boolean),
    ls: (d) => git("ls-tree", "--name-only", tag, `${d}/`).split("\n").filter(Boolean),
  };
}

export function buildCounts(before, after, beforeLabel, afterLabel) {
  const rows = [
    ["hooks", "Hooks (hooks.json)"],
    ["skills", "Skills"],
    ["agents", "Agents"],
    ["plugins", "Plugins (marketplace)"],
  ].map(([key, label]) => ({ key, label, before: before[key], after: after[key], status: "measured" }));
  rows.push({ key: "tokens", label: "Always-on tokens", before: null, after: null, status: "not-measured" });
  return { source: `git tags ${beforeLabel} and ${afterLabel}`, beforeLabel, afterLabel, metrics: rows };
}

export function buildDraft({ version, section, bodies = {}, counts = null }) {
  const entries = {};
  for (const it of section.items) {
    if (!it.pr) continue;
    entries[it.pr] = {
      impact: guessImpact(it),
      title: it.title,
      note: seedNote(bodies[it.pr]),
      do: "",
    };
  }
  const draft = { version, reviewed: false, measured: null };
  if (section.breaking.length) {
    draft.breaking = section.breaking.map((what) => ({ what, do: "", check: "", links: [] }));
  }
  if (counts) draft.counts = counts;
  draft.entries = entries;
  return draft;
}

function main(argv) {
  const args = argv.slice(2);
  const version = args.find((a) => /^\d+\.\d+\.\d+/.test(a));
  if (!version) {
    console.error("usage: release-notes-draft.mjs <version> [--prev <tag>] [--no-gh] [--write]");
    return 2;
  }
  const md = readFileSync(join(ROOT, "CHANGELOG.md"), "utf-8");
  const section = parseChangelogSection(md, version);
  if (!section) {
    console.error(`CHANGELOG.md has no section for ${version}`);
    return 2;
  }
  const bodies = {};
  if (!args.includes("--no-gh")) {
    for (const it of section.items) {
      if (!it.pr) continue;
      try {
        bodies[it.pr] = execFileSync("gh", ["pr", "view", it.pr, "--json", "body", "--jq", ".body"], { encoding: "utf-8" });
      } catch {
        bodies[it.pr] = "";
      }
    }
  }
  let counts = null;
  const prevIdx = args.indexOf("--prev");
  const prev = prevIdx >= 0 ? args[prevIdx + 1] : null;
  if (prev) {
    counts = buildCounts(measureTag(gitAt(prev)), measureTag(gitAt(`v${version}`)), prev, `v${version}`);
  }
  const draft = buildDraft({ version, section, bodies, counts });
  const json = `${JSON.stringify(draft, null, 2)}\n`;
  if (args.includes("--write")) {
    const out = join(ROOT, "release-notes", `v${version}.json`);
    if (existsSync(out)) {
      console.error(`${out} exists; not overwritten`);
      return 1;
    }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, json);
    console.error(`wrote ${out} (draft, reviewed=false)`);
  } else {
    process.stdout.write(json);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv));
}
