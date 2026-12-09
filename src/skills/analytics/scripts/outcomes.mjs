#!/usr/bin/env node
// ork:analytics outcomes: grade one finished skill run on the ARTIFACT it left, and write one small record
// to a LOCAL file the user can read.
//
//   node outcomes.mjs record --skill commit    --repo <dir> --since <sha before the run>
//   node outcomes.mjs record --skill review-pr --verdict <file> --diff <file>
//   node outcomes.mjs record --skill create-pr --pr-json <file>
//   node outcomes.mjs record --skill write-prd --prd <file>
//   node outcomes.mjs setting get | set off | set seats   (seats needs a person at a terminal)
//   node outcomes.mjs show
//
// This file has no network code and the plugin hooks do not call it. Sending records anywhere is a separate
// command behind the `seats` setting and is not part of this file. Output is one JSON object on stdout.
//
// The setting is `off` unless a person at a terminal turned it on. When it is off, or unreadable, `record`
// prints the grade and writes NOTHING (no file, no directory). Withdrawal stops recording at once, deletes the
// rows recorded under consent and keeps the consent receipts.
//
// Rules the code keeps:
//   - A record is built from named fields only, so a prompt, path, branch name or sha cannot reach it.
//   - A missing, empty or unreadable artifact is `unknown`, never `pass`.
//   - The agent's own account of the run is never an input.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GRADER_VERSION = "1";
const SKILLS = ["commit", "review-pr", "create-pr", "write-prd"];
const SETTINGS = ["off", "seats"];

export const CONSENT_TEXT = [
  "Record skill results on this machine? (off unless you turn it on)",
  "",
  "Who asks: the OrchestKit maintainers.",
  "What for: to see which skills succeed or fail, so we can fix them.",
  "What is recorded: for each run of commit, review-pr, create-pr or write-prd, one line in",
  "~/.claude/analytics/skill-outcomes.jsonl (readable only by you): the skill name, the plugin",
  "version, pass, fail or unknown, how it was checked, a rough duration, the Claude Code version,",
  "the model family and your seat label. Never your prompts, file names, repository names,",
  "code or paths.",
  "Nothing is sent anywhere by this setting. Sending, if it ever exists, is a separate step",
  "and needs this setting on.",
  "Kept until you withdraw. Turning it off stops recording at once and deletes the records",
  "made under this consent; the consent receipts stay as an audit trail.",
].join("\n");
export const CONSENT_VERSION = createHash("sha256").update(CONSENT_TEXT).digest("hex").slice(0, 16);

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)\s]+\))?!?: \S.*$/;
const TOKEN_SHAPE = /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/;
const PRD_HEADINGS = ["Summary", "Contacts", "Background", "Objective", "Market Segments", "Value Propositions", "Solution", "Release"];

// Everything this recorder creates is readable by its owner only.
function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}
function ownerAppend(file, text) {
  appendFileSync(file, text, { mode: 0o600 });
}
function ownerWrite(file, text) {
  writeFileSync(file, text, { mode: 0o600 });
}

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

// The git child must not reach a network or run a program named by repo config: lazy fetch is off, prompts are
// off, and the diff is read without textconv or an external diff driver.
const GIT_ENV = { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
function git(repo, args) {
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd: repo, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  });
}

// GIT_NO_LAZY_FETCH exists from git 2.45. On an older git a partial clone could fetch, so it is not graded.
function lazyFetchPossible(repo) {
  try {
    const match = /(\d+)\.(\d+)/.exec(execFileSync("git", ["--version"], { encoding: "utf8" }));
    const version = match ? Number(match[1]) * 1000 + Number(match[2]) : 0;
    if (version >= 2045) return false;
    return git(repo, ["config", "--get", "extensions.partialclone"]).trim() !== "";
  } catch {
    return true;
  }
}

// ---- graders: each returns { outcome, basis } ----
const unknown = { outcome: "unknown", basis: "artifact_check" };
const pass = { outcome: "pass", basis: "artifact_check" };
const fail = { outcome: "fail", basis: "artifact_check" };

export function gradeCommit(repo, since) {
  if (!repo || !/^[0-9a-f]{7,40}$/.test(since ?? "")) return unknown;
  let message;
  let patch;
  try {
    if (lazyFetchPossible(repo)) return unknown;
    const start = git(repo, ["rev-parse", "--verify", "--quiet", `${since}^{commit}`]).trim();
    const head = git(repo, ["rev-parse", "HEAD"]).trim();
    if (start === "" || head === "") return unknown;
    if (head === start) return fail;
    try {
      git(repo, ["merge-base", "--is-ancestor", start, "HEAD"]);
    } catch (error) {
      return error.status === 1 ? fail : unknown;
    }
    message = git(repo, ["log", "-1", "--format=%B"]);
    patch = git(repo, ["show", "HEAD", "--format=", "--patch", "--no-textconv", "--no-ext-diff"]);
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
  // A diff that is not a diff cannot check anything.
  if (!/^diff --git /m.test(diff) || !/^@@ /m.test(diff)) return unknown;
  // The verdict must be a verdict line: "Verdict: approve" in any markdown dress, not the word inside prose.
  if (!/^[#>*_\s-]*verdict[*_\s]*:[*_\s]*(approve|request[- ]changes)\b/im.test(verdict)) return fail;
  const ranges = diffRanges(diff);
  const bullet = /^\s*(?:[-*]|\d+[.)])\s+\S/;
  const marker = "(?:[-*]|\\d+[.)]|#{1,6})\\s*[*_]*";
  const findingStart = new RegExp(`^\\s*${marker}(issue|suggestion|nitpick|question|thought|todo|chore|typo|polish|blocker)\\b`, "i");
  const praiseStart = new RegExp(`^\\s*${marker}praise\\b`, "i");
  const sectionHeading = /^#{1,6}\s*[*_]*(blockers?|suggestions?|issues?|findings?|nitpicks?)\b/i;
  const location = /([\w./@-]*[\w-]\.[A-Za-z0-9]+):(\d+)/g;
  const inDiff = ([, file, row]) => (ranges.get(file) ?? []).some(([from, to]) => Number(row) >= from && Number(row) <= to);
  let section = false;
  let content = 0;
  for (const line of verdict.split("\n")) {
    if (praiseStart.test(line)) {
      content += 1;
      continue;
    }
    const finding = findingStart.test(line) || (section && bullet.test(line));
    if (!finding && /^#{1,6}\s/.test(line)) section = sectionHeading.test(line);
    const places = [...line.matchAll(location)];
    if (finding || places.length > 0) {
      content += 1;
      if (places.length === 0 || !places.every(inDiff)) return fail;
    }
  }
  return content === 0 ? fail : pass;
}

// The PR record is a file the caller supplies; the recorder makes no network call to fetch it. The basis says so.
export function gradeCreatePr(prJsonPath) {
  const callerSupplied = { basis: "caller_supplied" };
  const text = readText(prJsonPath);
  if (text === null) return { outcome: "unknown", ...callerSupplied };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { outcome: "unknown", ...callerSupplied };
  }
  if (typeof parsed !== "object" || parsed === null || typeof parsed.title !== "string") return { outcome: "unknown", ...callerSupplied };
  if (!Number.isInteger(parsed.number) || parsed.number < 1 || !["OPEN", "CLOSED", "MERGED"].includes(parsed.state)) {
    return { outcome: "unknown", ...callerSupplied };
  }
  const title = parsed.title.trim();
  if (title.length > 72 || !CONVENTIONAL.test(title)) return { outcome: "fail", ...callerSupplied };
  return { outcome: "pass", ...callerSupplied };
}

export function gradeWritePrd(prdPath) {
  const raw = readText(prdPath);
  if (raw === null) return unknown;
  // Headings inside a fenced code block are an example, not the document.
  const text = raw.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/^(```|~~~)[^\n]*\n[\s\S]*$/m, "");
  const heads = [...text.matchAll(/^## .*$/gm)];
  const wanted = PRD_HEADINGS.map((name, index) => `${index + 1}:${name}`);
  let cursor = 0;
  for (let index = 0; index < heads.length && cursor < wanted.length; index += 1) {
    const match = /^## (\d)\. (.+?)\s*$/.exec(heads[index][0]);
    if (!match || `${match[1]}:${match[2]}` !== wanted[cursor]) continue;
    const from = heads[index].index + heads[index][0].length;
    const to = index + 1 < heads.length ? heads[index + 1].index : text.length;
    if (text.slice(from, to).replace(/\s/g, "").length < 20) return fail;
    cursor += 1;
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
      if (typeof manifest.version === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-(?:alpha|beta|rc)\.\d{1,3})?$/.test(manifest.version)) return manifest.version;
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
    cc_version: /^[1-9]\d?\.\d{1,3}\.\d{1,3}$/.test(options["cc-version"] ?? "") ? options["cc-version"] : null,
    model_family: ["opus", "sonnet", "haiku", "fable", "other"].includes(options["model-family"]) ? options["model-family"] : null,
    consent_version: setting.share === "seats" ? CONSENT_VERSION : null,
  };
  // The seat label is typed once by the person at the terminal and stored with the setting; no argument sets it.
  if (setting.share === "seats" && /^[a-z0-9]{2,6}$/.test(setting.seat ?? "")) record.seat = setting.seat;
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
  if (skill === "commit") graded = gradeCommit(typeof options.repo === "string" ? options.repo : null, typeof options.since === "string" ? options.since : null);
  else if (skill === "review-pr") graded = gradeReviewPr(options.verdict, options.diff);
  else if (skill === "create-pr") graded = gradeCreatePr(options["pr-json"]);
  else graded = gradeWritePrd(options.prd);

  const dir = analyticsDir();
  const setting = readSetting(dir);
  const record = buildRecord(skill, graded, options, setting);
  // Off or unreadable: print the grade and write nothing. Only a person's `seats` setting lets a row be stored.
  if (setting.share === "seats") {
    ensureDir(dir);
    ownerAppend(join(dir, "skill-outcomes.jsonl"), `${JSON.stringify(record)}\n`);
  }
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

// Rows recorded under consent are deleted when consent is withdrawn; rows that never carried consent stay.
// A line that is not JSON is kept (it cannot be judged, and it is never sent).
function dropConsentedRows(dir) {
  const file = join(dir, "skill-outcomes.jsonl");
  if (!existsSync(file)) return;
  const kept = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      if (JSON.parse(line).consent_version != null) continue;
    } catch {
      // keep it
    }
    kept.push(line);
  }
  ownerWrite(`${file}.tmp`, kept.length > 0 ? `${kept.join("\n")}\n` : "");
  renameSync(`${file}.tmp`, file);
}

function readTypedLine() {
  const startedAt = Date.now();
  const buffer = Buffer.alloc(1);
  let line = "";
  for (;;) {
    let count;
    try {
      count = readSync(0, buffer, 0, 1, null);
    } catch (error) {
      // A terminal with nothing typed yet can answer EAGAIN; wait and try again, for at most two minutes.
      if (error.code === "EAGAIN" && Date.now() - startedAt < 120000) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        continue;
      }
      break;
    }
    if (count === 0) break;
    const char = buffer.toString("utf8");
    if (char === "\n") break;
    line += char;
    if (line.length > 64) break;
  }
  return line.replace(/\r$/, "");
}

// Appends the withdrawal receipt only if the last receipt is a grant. Idempotent, so a retry after a failed
// write recovers the receipt and a second `off` adds nothing.
function ensureWithdrawalReceipt(dir) {
  const file = join(dir, "outcomes-consent.jsonl");
  if (!existsSync(file)) return;
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "");
  let last = null;
  try {
    last = JSON.parse(lines.at(-1) ?? "null");
  } catch {
    last = null;
  }
  if (!last || last.event !== "granted") return;
  const receipt = { event: "withdrawn", install_id: last.install_id ?? null, at: new Date().toISOString(), consent_version: last.consent_version ?? CONSENT_VERSION, purpose: "skill-outcomes", method: "setting" };
  ownerAppend(file, `${JSON.stringify(receipt)}\n`);
}

function commandSetting(positional) {
  const dir = analyticsDir();
  const action = positional[1];
  const current = readSetting(dir);
  if (action === "get" || action === undefined) {
    process.stdout.write(`${JSON.stringify({ share: current.share })}\n`);
    return;
  }
  if (action !== "set") usage("usage: setting get | setting set off | setting set seats");
  const value = positional[2];
  if (!SETTINGS.includes(value)) usage(`value must be one of ${SETTINGS.join(", ")} (public is not available)`);

  if (value === "off") {
    // Fail closed, in this order: stop recording, delete what was recorded under consent, then write the receipt.
    // If the receipt write fails the command exits non-zero, but recording is already off and the rows are gone;
    // running `setting set off` again writes the missing receipt.
    if (current.share === "seats") {
      ensureDir(dir);
      ownerWrite(join(dir, "outcomes-setting.json"), `${JSON.stringify({ share: "off", updated: new Date().toISOString() })}\n`);
    }
    dropConsentedRows(dir);
    ensureWithdrawalReceipt(dir);
    process.stdout.write(`${JSON.stringify({ share: "off" })}\n`);
    return;
  }

  if (current.share === "seats") {
    process.stdout.write(`${JSON.stringify({ share: "seats" })}\n`);
    return;
  }
  // Consent is a person's act. A flag cannot give it, and neither can a shell with no terminal.
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    process.stderr.write(`${CONSENT_TEXT}\n\nNothing was changed. Turning this on needs an interactive terminal with a person at it: run \`setting set seats\` yourself in a terminal.\n`);
    process.exit(2);
  }
  process.stdout.write(`${CONSENT_TEXT}\n\nType YES to turn this on: `);
  if (readTypedLine() !== "YES") {
    process.stdout.write("\nNothing was changed.\n");
    process.exit(2);
  }
  process.stdout.write("Seat label (2 to 6 lowercase letters or digits, your own name for this machine): ");
  const seat = readTypedLine();
  if (!/^[a-z0-9]{2,6}$/.test(seat)) {
    process.stdout.write("\nThat is not a valid seat label. Nothing was changed.\n");
    process.exit(2);
  }

  // The receipt first. If it cannot be written the setting stays off and the command fails; a retry starts clean.
  ensureDir(dir);
  const installId = randomUUID();
  const now = new Date().toISOString();
  ownerAppend(join(dir, "outcomes-consent.jsonl"), `${JSON.stringify({ event: "granted", install_id: installId, at: now, consent_version: CONSENT_VERSION, purpose: "skill-outcomes", method: "tty_typed" })}\n`);
  ownerWrite(join(dir, "outcomes-setting.json"), `${JSON.stringify({ share: "seats", install_id: installId, seat, updated: now })}\n`);
  process.stdout.write(`${JSON.stringify({ share: "seats" })}\n`);
}

function commandShow() {
  const file = join(analyticsDir(), "skill-outcomes.jsonl");
  process.stdout.write(existsSync(file) ? readFileSync(file, "utf8") : "");
}

function main() {
  const { positional, options } = parse(process.argv.slice(2));
  const command = positional[0];
  if (command === "record") commandRecord(options);
  else if (command === "setting") commandSetting(positional);
  else if (command === "show") commandShow();
  else usage("usage: outcomes.mjs record | setting | show");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
