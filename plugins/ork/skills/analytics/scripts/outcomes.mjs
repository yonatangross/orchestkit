#!/usr/bin/env node
// ork:analytics outcomes: grade one finished skill run on the ARTIFACT it left, and write one small record
// to a LOCAL file the user can read.
//
//   node outcomes.mjs record --skill commit    --repo <dir>
//   node outcomes.mjs record --skill review-pr --verdict <file> --diff <file>
//   node outcomes.mjs record --skill create-pr --pr-json <file>
//   node outcomes.mjs record --skill write-prd --prd <file>
//   node outcomes.mjs setting get | set off | set seats --yes
//   node outcomes.mjs show
//
// This file has no network code and the plugin hooks do not call it. Sending records anywhere is a separate
// command behind the `seats` setting and is not part of this file. Output is one JSON object on stdout.
//
// Rules the code keeps:
//   - A record is built from named fields only, so a prompt, path, branch name or sha cannot reach it.
//   - A missing, empty or unreadable artifact is `unknown`, never `pass`.
//   - The agent's own account of the run is never an input.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GRADER_VERSION = "1";
const SKILLS = ["commit", "review-pr", "create-pr", "write-prd"];
const SETTINGS = ["off", "seats"];

export const CONSENT_TEXT = [
  "Share skill results with OrchestKit? (off unless you turn it on)",
  "",
  "Who asks: the OrchestKit maintainers, who run the project's analytics server.",
  "What for: to see which skills succeed or fail, so we can fix them.",
  "What is sent: the skill name, the plugin version, pass or fail, how it was",
  "checked, a rough duration, and the Claude Code version. Never your prompts,",
  "file names, repository names, code or paths. You can read every record in",
  "~/.claude/analytics/skill-outcomes.jsonl before anything is sent.",
  "You can turn this off at any time with the same setting; sending stops at once.",
].join("\n");
export const CONSENT_VERSION = createHash("sha256").update(CONSENT_TEXT).digest("hex").slice(0, 16);

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)\s]+\))?!?: \S.*$/;
const TOKEN_SHAPE = /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/;
const PRD_HEADINGS = ["Summary", "Contacts", "Background", "Objective", "Market Segments", "Value Propositions", "Solution", "Release"];

function analyticsDir() {
  return process.env.ORK_ANALYTICS_DIR || join(homedir(), ".claude", "analytics");
}

// ---- readers: any failure to read is "no artifact", reported as unknown by the caller ----
function readText(path) {
  if (!path) return null;
  try {
    const text = readFileSync(path, "utf8");
    return text.trim() === "" ? null : text;
  } catch {
    return null;
  }
}

function git(repo, args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
}

// ---- graders: each returns { outcome, basis } ----
const unknown = { outcome: "unknown", basis: "artifact_check" };
const pass = { outcome: "pass", basis: "artifact_check" };
const fail = { outcome: "fail", basis: "artifact_check" };

export function gradeCommit(repo) {
  if (!repo) return unknown;
  let message;
  let patch;
  try {
    message = git(repo, ["log", "-1", "--format=%B"]);
    patch = git(repo, ["show", "HEAD", "--format=", "--patch"]);
  } catch {
    return unknown;
  }
  const subject = message.split("\n")[0].trim();
  if (subject === "") return unknown;
  if (!CONVENTIONAL.test(subject)) return fail;
  if (TOKEN_SHAPE.test(patch)) return fail;
  return pass;
}

// New-side line ranges per file from a unified diff.
function diffRanges(diff) {
  const ranges = new Map();
  let file = null;
  for (const line of diff.split("\n")) {
    const target = /^\+\+\+ b\/(.+)$/.exec(line);
    if (target) {
      file = target[1];
      if (!ranges.has(file)) ranges.set(file, []);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && file) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      ranges.get(file).push([start, start + Math.max(count, 1) - 1]);
    }
  }
  return ranges;
}

export function gradeReviewPr(verdictPath, diffPath) {
  const verdict = readText(verdictPath);
  const diff = readText(diffPath);
  if (verdict === null || diff === null) return unknown;
  if (!/verdict[^\n]*\b(approve|request[- ]changes)\b/i.test(verdict)) return fail;
  const ranges = diffRanges(diff);
  const finding = /^\s*[-*]\s+(issue|suggestion|nitpick|question|thought|todo|chore|typo|polish)\b/i;
  const location = /([\w./@-]*[\w-]\.[A-Za-z0-9]+):(\d+)/;
  for (const line of verdict.split("\n")) {
    if (!finding.test(line)) continue;
    const where = location.exec(line);
    if (!where) return fail;
    const spans = ranges.get(where[1]);
    const row = Number(where[2]);
    if (!spans || !spans.some(([from, to]) => row >= from && row <= to)) return fail;
  }
  return pass;
}

export function gradeCreatePr(prJsonPath) {
  const text = readText(prJsonPath);
  if (text === null) return unknown;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return unknown;
  }
  if (typeof parsed !== "object" || parsed === null || typeof parsed.title !== "string") return unknown;
  const title = parsed.title.trim();
  if (title.length > 72 || !CONVENTIONAL.test(title)) return fail;
  return pass;
}

export function gradeWritePrd(prdPath) {
  const text = readText(prdPath);
  if (text === null) return unknown;
  const found = [...text.matchAll(/^## (\d)\. (.+?)\s*$/gm)].map((match) => `${match[1]}:${match[2]}`);
  const wanted = PRD_HEADINGS.map((name, index) => `${index + 1}:${name}`);
  let cursor = 0;
  for (const heading of found) {
    if (heading === wanted[cursor]) cursor += 1;
  }
  return cursor === wanted.length ? pass : fail;
}

// ---- the record: a closed shape built from named fields ----
function bucket(startedMs, endedMs) {
  const start = Number(startedMs);
  const end = Number(endedMs);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const seconds = (end - start) / 1000;
  if (seconds < 10) return "<10s";
  if (seconds < 60) return "<1m";
  if (seconds < 300) return "<5m";
  return ">=5m";
}

function pluginVersion() {
  const candidates = [];
  if (process.env.CLAUDE_PLUGIN_ROOT) candidates.push(process.env.CLAUDE_PLUGIN_ROOT);
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 5; depth += 1) {
    candidates.push(dir);
    dir = dirname(dir);
  }
  for (const candidate of candidates) {
    try {
      const manifest = JSON.parse(readFileSync(join(candidate, ".claude-plugin", "plugin.json"), "utf8"));
      if (typeof manifest.version === "string" && /^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(manifest.version)) return manifest.version;
    } catch {
      // not this directory
    }
  }
  return null;
}

function readSetting(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, "outcomes-setting.json"), "utf8"));
    return SETTINGS.includes(parsed.share) ? parsed : { share: "off" };
  } catch {
    return { share: "off" };
  }
}

function buildRecord(skill, graded, options, setting) {
  const version = pluginVersion();
  const record = {
    record_id: randomUUID(),
    day: new Date().toISOString().slice(0, 10),
    skill,
    version,
    channel: version === null ? null : /-/.test(version) ? "alpha" : "stable",
    outcome: graded.outcome,
    basis: graded.basis,
    grader: "code",
    grader_version: GRADER_VERSION,
    failure_class: graded.outcome === "fail" ? "unknown" : null,
    duration_bucket: bucket(options["started-ms"], options["ended-ms"]),
    harness: ["claude-code", "other"].includes(options.harness) ? options.harness : "claude-code",
    cc_version: /^\d+\.\d+\.\d+$/.test(options["cc-version"] ?? "") ? options["cc-version"] : null,
    model_family: ["opus", "sonnet", "haiku", "fable", "other"].includes(options["model-family"]) ? options["model-family"] : null,
    consent_version: setting.share === "seats" ? CONSENT_VERSION : null,
  };
  if (setting.share === "seats" && /^[a-z0-9]{2,6}$/.test(options.seat ?? "")) record.seat = options.seat;
  return record;
}

// ---- commands ----
function parse(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) options[name] = true;
      else {
        options[name] = next;
        index += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, options };
}

function usage(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function commandRecord(options) {
  const skill = options.skill;
  if (!SKILLS.includes(skill)) usage(`--skill must be one of ${SKILLS.join(", ")}`);
  let graded;
  if (skill === "commit") graded = gradeCommit(typeof options.repo === "string" ? options.repo : null);
  else if (skill === "review-pr") graded = gradeReviewPr(options.verdict, options.diff);
  else if (skill === "create-pr") graded = gradeCreatePr(options["pr-json"]);
  else graded = gradeWritePrd(options.prd);

  const dir = analyticsDir();
  const record = buildRecord(skill, graded, options, readSetting(dir));
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "skill-outcomes.jsonl"), `${JSON.stringify(record)}\n`);
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function commandSetting(positional, options) {
  const dir = analyticsDir();
  const action = positional[1];
  const current = readSetting(dir);
  if (action === "get" || action === undefined) {
    process.stdout.write(`${JSON.stringify({ share: current.share })}\n`);
    return;
  }
  if (action !== "set") usage("usage: setting get | setting set off | setting set seats --yes");
  const value = positional[2];
  if (!SETTINGS.includes(value)) usage(`value must be one of ${SETTINGS.join(", ")} (public is not available)`);

  if (value === "seats" && options.yes !== true) {
    process.stderr.write(`${CONSENT_TEXT}\n\nNothing was changed. To turn this on, run the same command with --yes.\n`);
    process.exit(2);
  }
  if (value === current.share) {
    process.stdout.write(`${JSON.stringify({ share: current.share })}\n`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  const installId = current.install_id ?? randomUUID();
  writeFileSync(join(dir, "outcomes-setting.json"), `${JSON.stringify({ share: value, install_id: installId, updated: new Date().toISOString() })}\n`);
  const receipt = value === "seats"
    ? { event: "granted", install_id: installId, at: new Date().toISOString(), consent_version: CONSENT_VERSION, purpose: "skill-outcomes", method: "setting" }
    : { event: "withdrawn", install_id: installId, at: new Date().toISOString(), consent_version: CONSENT_VERSION, purpose: "skill-outcomes", method: "setting" };
  appendFileSync(join(dir, "outcomes-consent.jsonl"), `${JSON.stringify(receipt)}\n`);
  process.stdout.write(`${JSON.stringify({ share: value })}\n`);
}

function commandShow() {
  const file = join(analyticsDir(), "skill-outcomes.jsonl");
  process.stdout.write(existsSync(file) ? readFileSync(file, "utf8") : "");
}

function main() {
  const { positional, options } = parse(process.argv.slice(2));
  const command = positional[0];
  if (command === "record") commandRecord(options);
  else if (command === "setting") commandSetting(positional, options);
  else if (command === "show") commandShow();
  else usage("usage: outcomes.mjs record | setting | show");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
