#!/usr/bin/env node
// ork:analytics outcomes: grade one finished skill run on the ARTIFACT it left, and write one small record
// to a LOCAL file the user can read.
//
//   node outcomes.mjs record --skill commit    --repo <dir> --since <sha before the run> --started-ms <ms>
//   node outcomes.mjs record --skill review-pr --verdict <file> --diff <file> --started-ms <ms>
//   node outcomes.mjs record --skill create-pr --pr-json <file> --repo <dir> --since <sha> --started-ms <ms>
//   node outcomes.mjs record --skill write-prd --prd <file> --started-ms <ms>
//   node outcomes.mjs setting get | set off | set seats   (seats needs a person at a terminal)
//   node outcomes.mjs show
//   node outcomes.mjs send        (DRY RUN: prints what would be sent, sends nothing, needs the seats setting)
//
// This file has no network code and the plugin hooks do not call it. `send` lists records and sends nothing;
// a real send is a later release behind its own confirm step. Output is one JSON object on stdout.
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
import { appendFileSync, chmodSync, closeSync, constants, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir, hostname } from "node:os";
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
  tightenFile(file);
  appendFileSync(file, text, { mode: 0o600 });
}
function ownerWrite(file, text) {
  tightenFile(file);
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

// The git child gets a scrubbed environment and fixed flags. It must not reach a network, start a program named by
// the caller's environment or by config (a signature verifier, a textconv driver, a fsmonitor), or write a trace
// or diagnostic file: nothing from the caller's environment is passed on except PATH, and no global or system
// git config is read. Lazy fetch is off, prompts are off, and the diff is read without textconv or an external
// diff program. This applies to every git call, including the version probe, and to off mode.
function gitEnv() {
  return {
    PATH: process.env.PATH || "/usr/bin:/bin",
    HOME: "/nonexistent",
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_PAGER: "cat",
  };
}
const GIT_FLAGS = [
  "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.pager=cat", "-c", "core.sshCommand=false",
  "-c", "log.showSignature=false", "-c", "protocol.allow=never", "-c", "credential.helper=",
];
function git(repo, args) {
  return execFileSync("git", [...GIT_FLAGS, ...args], {
    cwd: repo, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  });
}

// GIT_NO_LAZY_FETCH exists from git 2.45. On an older git a partial clone could fetch, so it is not graded.
function lazyFetchPossible(repo) {
  try {
    const match = /(\d+)\.(\d+)/.exec(execFileSync("git", ["--version"], { encoding: "utf8", env: gitEnv() }));
    const version = match ? Number(match[1]) * 1000 + Number(match[2]) : 0;
    if (version >= 2045) return false;
    return git(repo, ["config", "--get", "extensions.partialclone"]).trim() !== "";
  } catch {
    return true;
  }
}

// Fenced code and HTML comments are examples or hidden text, not the document.
function stripFences(text) {
  return text.replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, "").replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*$/m, "");
}
// Comments are cut one at a time until no opener is left, so a removal can never join two halves into a new
// opener (`<!<!---->--`), and an unterminated opener hides the rest of the text.
function stripComments(text) {
  let out = text;
  for (;;) {
    const open = out.indexOf("<!--");
    if (open === -1) return out;
    const close = out.indexOf("-->", open + 4);
    out = close === -1 ? out.slice(0, open) : out.slice(0, open) + out.slice(close + 3);
  }
}

// An artifact is evidence of this run only if it was written after the run started (a second of clock slack).
function ranAfter(path, started) {
  if (typeof path !== "string" || !Number.isFinite(started)) return false;
  try {
    return statSync(path).mtimeMs >= started - 1000;
  } catch {
    return false;
  }
}

// ---- graders: each returns { outcome, basis } ----
const unknown = { outcome: "unknown", basis: "artifact_check" };
const pass = { outcome: "pass", basis: "artifact_check" };
const fail = { outcome: "fail", basis: "artifact_check" };

// Where HEAD stands against the run: a commit made after the start sha, by a run that started before it.
function headFromRun(repo, since, started) {
  if (!repo || !/^[0-9a-f]{7,40}$/.test(since ?? "") || !Number.isFinite(started)) return { kind: "unknown" };
  try {
    if (lazyFetchPossible(repo)) return { kind: "unknown" };
    const start = git(repo, ["rev-parse", "--verify", "--quiet", `${since}^{commit}`]).trim();
    const head = git(repo, ["rev-parse", "HEAD"]).trim();
    if (start === "" || head === "") return { kind: "unknown" };
    if (head === start) return { kind: "fail", head };
    try {
      git(repo, ["merge-base", "--is-ancestor", start, "HEAD"]);
    } catch (error) {
      return error.status === 1 ? { kind: "fail", head } : { kind: "unknown" };
    }
    const committed = Number(git(repo, ["log", "-1", "--format=%ct", "--no-show-signature"]).trim());
    if (!Number.isFinite(committed) || (committed + 1) * 1000 < started) return { kind: "unknown" };
    return { kind: "ok", head };
  } catch {
    return { kind: "unknown" };
  }
}

export function gradeCommit(repo, since, started) {
  const from = headFromRun(repo, since, started);
  if (from.kind !== "ok") return from.kind === "fail" ? fail : unknown;
  let subjects;
  let patch = "";
  try {
    // Every commit from the start sha to HEAD, not only HEAD: each subject must be a Conventional Commit, and the
    // whole range patch must hold no token shape. More than 50 commits is not graded.
    subjects = git(repo, ["log", `${since}..HEAD`, "--no-merges", "--format=%s", "--no-show-signature"]).split("\n").map((line) => line.trim()).filter(Boolean);
    if (subjects.length === 0 || subjects.length > 50) return unknown;
    // Each commit's own patch is scanned for token shapes in the lines it ADDS. The endpoint diff would let a
    // token added in one commit and removed in the next cancel out; a commit that only removes one is not a fail.
    // Merge commits are scanned too: their combined diff holds the lines the merge itself introduced (in no parent).
    for (const sha of git(repo, ["rev-list", `${since}..HEAD`]).split("\n").filter(Boolean)) {
      const parents = Math.max(1, git(repo, ["rev-list", "--parents", "-n", "1", sha]).split(" ").length - 1);
      const shown = git(repo, ["show", sha, "--format=", "--cc", "--patch", "--no-textconv", "--no-ext-diff", "--no-show-signature"]);
      if (TOKEN_SHAPE.test(addedLines(shown, parents))) patch = "token";
    }
  } catch {
    return unknown;
  }
  if (!subjects.every((subject) => CONVENTIONAL.test(subject))) return fail;
  if (patch === "token") return fail;
  return pass;
}

// The lines a patch adds, read hunk by hunk. A file header (`+++ b/x`) can only stand OUTSIDE a hunk, so a source
// line that begins with `++` (shown as `+++...`) is content, not a header. `columns` is the number of parents:
// a combined diff of a merge puts one marker column per parent, and a line counts as added only when every column
// says `+` (the line is in no parent). A plain diff has one column.
function addedLines(patch, columns = 1) {
  const added = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (/^diff /.test(line)) {
      inHunk = false;
      continue;
    }
    if (/^@@/.test(line)) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.slice(0, columns) === "+".repeat(columns)) added.push(line.slice(columns));
  }
  return added.join("\n");
}

// New-side line ranges per file from a unified diff. Each hunk header says how many lines the hunk holds, and
// exactly that many lines are skipped, so a content line that looks like a file header is never read as one.
function diffRanges(diff) {
  const ranges = new Map();
  let file = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("\\")) continue;
      if (line.startsWith("-")) oldLeft -= 1;
      else if (line.startsWith("+")) newLeft -= 1;
      else {
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    const target = /^\+\+\+ (?:b\/(.+)|\/dev\/null)$/.exec(line);
    if (target) {
      file = target[1] ?? null;
      if (file && !ranges.has(file)) ranges.set(file, []);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
      if (file) {
        const start = Number(hunk[2]);
        ranges.get(file).push([start, start + Math.max(newLeft, 1) - 1]);
      }
    }
  }
  return ranges;
}

// Both files are supplied by the caller, so the basis says so.
export function gradeReviewPr(verdictPath, diffPath, started) {
  return { outcome: gradeReview(verdictPath, diffPath, started).outcome, basis: "caller_supplied" };
}

function gradeReview(verdictPath, diffPath, started) {
  if (!ranAfter(verdictPath, started) || !ranAfter(diffPath, started)) return unknown;
  const rawVerdict = readText(verdictPath);
  const diff = readText(diffPath);
  if (rawVerdict === null || diff === null) return unknown;
  // A line indented by 4 or more spaces, or a tab, is an indented code block: not a verdict and not a finding.
  const verdict = stripComments(stripFences(rawVerdict)).split("\n").filter((line) => !/^( {4,}|\t)/.test(line)).join("\n");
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
  let anchored = 0;
  for (const line of verdict.split("\n")) {
    const places = [...line.matchAll(location)];
    if (praiseStart.test(line)) {
      // Praise needs no location, but one that is named must be in the diff.
      if (places.length > 0 && !places.every(inDiff)) return fail;
      if (places.length > 0) anchored += 1;
      continue;
    }
    const finding = findingStart.test(line) || (section && bullet.test(line));
    if (!finding && /^#{1,6}\s/.test(line)) section = sectionHeading.test(line);
    if (finding || places.length > 0) {
      if (places.length === 0 || !places.every(inDiff)) return fail;
      anchored += 1;
    }
  }
  // A review with nothing anchored in the diff (no findings, or praise only) is not evidence of a review.
  return anchored === 0 ? unknown : pass;
}

// Local evidence that the PR's head reached the PR's repository: a configured remote whose url names that
// github.com repository (https or ssh form) and a remote-tracking ref of that remote pointing at the head. A
// checkout with no such remote, or a head that was never pushed, cannot show that a PR exists.
// The PR itself must be evidenced too (#5699): GitHub serves `refs/pull/<number>/head` only for a PR that exists, so
// the caller fetches that ref into a namespace of its own, outside refs/remotes, with a GLOB refspec:
//   git fetch <remote> '+refs/pull/<number>/head*:refs/ork-pr/<remote>/<number>/head*'
// A source without a glob is expanded like a short name: when refs/pull/<number>/head is absent git falls back to
// refs/tags/refs/pull/<number>/head and refs/heads/refs/pull/<number>/head, so a tag or branch with that name would
// land here. A glob source matches the literal ref only; with no PR it fetches nothing.
// and the recorder requires refs/ork-pr/<remote>/<number>/head, for a remote of the PR's repository, at the head.
// A plain fetch never writes there: a default refspec maps branches into refs/remotes, so a branch that happens to
// be named `pull/<number>/head` lands in refs/remotes and is not evidence. Without the ref the grade stays unknown.
// The recorder makes no network call: it reads the ref the caller's fetch left, and offline it cannot tell which
// source ref a fetch (or a hand-made `git update-ref`) put there.
function pushedToPrRepo(repo, prUrl, head) {
  const target = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(prUrl);
  if (!target) return false;
  const want = `${target[1]}/${target[2]}`.toLowerCase();
  try {
    const names = new Set();
    for (const line of git(repo, ["config", "--get-regexp", "^remote\\..*\\.url$"]).split("\n")) {
      const found = /^remote\.(.+)\.url (.+)$/.exec(line.trim());
      if (!found) continue;
      const url = found[2].trim().replace(/\/$/, "").replace(/\.git$/, "");
      const named = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)$/.exec(url);
      if (named && named[1].toLowerCase() === want) names.add(found[1]);
    }
    if (names.size === 0) return false;
    const refs = git(repo, ["for-each-ref", "--points-at", head, "--format=%(refname)", "refs/remotes/", "refs/ork-pr/"]).split("\n").filter(Boolean);
    const pullRefs = [...names].map((name) => `refs/ork-pr/${name}/${target[3]}/head`);
    const pushed = refs.some((ref) => [...names].some((name) => ref.startsWith(`refs/remotes/${name}/`)));
    return pushed && refs.some((ref) => pullRefs.includes(ref));
  } catch {
    return false;
  }
}

// The PR record is a file the caller supplies (the fields `gh pr view --json number,title,state,url,headRefOid,
// createdAt` prints); the recorder makes no network call to fetch a PR, so the basis says caller_supplied. It
// counts as evidence only if it is anchored in this run: the file is newer than the run, the PR was created after
// the run started, its head is this checkout's HEAD, and HEAD is a new commit after the start sha.
export function gradeCreatePr(prJsonPath, repo, since, started) {
  const callerSupplied = { basis: "caller_supplied" };
  const unanchored = { outcome: "unknown", ...callerSupplied };
  if (!ranAfter(prJsonPath, started)) return unanchored;
  const text = readText(prJsonPath);
  if (text === null) return unanchored;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return unanchored;
  }
  if (typeof parsed !== "object" || parsed === null || typeof parsed.title !== "string") return unanchored;
  if (!Number.isInteger(parsed.number) || parsed.number < 1 || !["OPEN", "CLOSED", "MERGED"].includes(parsed.state)) return unanchored;
  const url = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/.exec(String(parsed.url ?? ""));
  if (!url || Number(url[1]) !== parsed.number) return unanchored;
  if (!/^[0-9a-f]{40}$/.test(String(parsed.headRefOid ?? ""))) return unanchored;
  const created = Date.parse(String(parsed.createdAt ?? ""));
  if (!Number.isFinite(created) || created < started - 1000) return unanchored;
  const from = headFromRun(repo, since, started);
  if (from.kind !== "ok" || from.head !== parsed.headRefOid) return unanchored;
  if (!pushedToPrRepo(repo, parsed.url, from.head)) return unanchored;
  const title = parsed.title.trim();
  if (title.length > 72 || !CONVENTIONAL.test(title)) return { outcome: "fail", ...callerSupplied };
  return { outcome: "pass", ...callerSupplied };
}

export function gradeWritePrd(prdPath, started) {
  if (!ranAfter(prdPath, started)) return unknown;
  const raw = readText(prdPath);
  if (raw === null) return unknown;
  // Headings inside a fenced code block are an example, not the document.
  const text = stripComments(stripFences(raw));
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
// A time in milliseconds since the epoch is exactly 13 digits with no leading zero (2001 to 2286). A flag with no
// value, an empty string, seconds, a tiny number, thirteen zeros or an exponent is rejected BEFORE any conversion,
// so it can never become 0 or 1 ms; the converted value is checked against the same range as well.
function strictMs(value) {
  if (typeof value !== "string" || !/^[1-9]\d{12}$/.test(value)) return Number.NaN;
  const ms = Number(value);
  return ms >= 1e12 && ms < 1e13 ? ms : Number.NaN;
}

function bucket(startedMs, endedMs) {
  const start = strictMs(startedMs);
  const end = strictMs(endedMs);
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

// "absent", "off", "seats", or "unreadable" (the file exists but cannot be read or is not a valid setting). An
// unreadable setting reads as off for recording (fail closed), but a withdrawal must still replace it.

// A file or folder the consent gate may believe: the right kind, owned by the person running this command, and not
// writable by group or world. (A link, another user's file or a loosely permissioned one could carry a grant the
// person never gave.) Where the platform has no user ids (Windows) only the kind is checked.
export function isTrustedStat(stat, uid, kind) {
  if (kind === "file" ? !stat.isFile() : !stat.isDirectory()) return false;
  if (uid === null || uid === undefined) return true;
  return stat.uid === uid && (stat.mode & 0o022) === 0;
}
const currentUid = () => (typeof process.getuid === "function" ? process.getuid() : null);

// Reads a file without following a link at its last component, and only if isTrustedStat holds for the opened file.
// Any failure answers null: unknown is not consent.
function readTrusted(file) {
  let fd = -1;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    if (!isTrustedStat(fstatSync(fd), currentUid(), "file")) return null;
    return readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // already closed
      }
    }
  }
}
// The analytics folder itself: a person's own folder that nobody else can write into. A link to such a folder is
// fine (people move it), the folder it leads to is judged.
function trustedDirectory(dir) {
  try {
    return isTrustedStat(statSync(dir), currentUid(), "directory");
  } catch {
    return false;
  }
}

function settingState(dir) {
  const file = join(dir, "outcomes-setting.json");
  if (!existsSync(file)) return "absent";
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return SETTINGS.includes(parsed.share) ? parsed.share : "unreadable";
  } catch {
    return "unreadable";
  }
}

function readSetting(dir) {
  try {
    const parsed = JSON.parse(readTrusted(join(dir, "outcomes-setting.json")) ?? "null");
    return parsed !== null && typeof parsed === "object" && SETTINGS.includes(parsed.share) ? parsed : { share: "off" };
  } catch {
    return { share: "off" };
  }
}

function buildRecord(skill, graded, options, active) {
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
    consent_version: active ? CONSENT_VERSION : null,
  };
  // The seat label is typed once by the person at the terminal and stored with the setting; no argument sets it.
  if (active && active.seat) record.seat = active.seat;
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

// One lock around "is consent active, then append" and around withdrawal, so a record cannot read `seats`, pause,
// and append after another process withdrew and deleted the rows. Node has no flock, so the lock is a file whose
// liveness is its owner PROCESS, never its age (#5699):
//
// - Taking it: the record (`<pid>:<random token>:<start nonce>:<host>:<pid namespace>`) is written to a private temp
//   file first, and the temp file is hard-linked to outcomes.lock. link() fails if the path exists, so the lock path
//   never exists without its owner's full record. On a filesystem without hard links (EPERM, ENOTSUP, EOPNOTSUPP,
//   EXDEV, ENOSYS, EMLINK) the lock is created with O_EXCL and the record written into it; a reader can then see it
//   empty or half written, and such a lock is never judged dead (below), so the fallback cannot be robbed.
// - Judging it: a lock is stale only when its owner is provably gone: the record is complete, it was written on this
//   host and in this pid namespace, and `process.kill(pid, 0)` finds no such process, or (Linux) the pid now belongs
//   to another process, seen by the boot id and the process start time recorded with it. Elsewhere a reused pid keeps
//   a dead owner's lock held: it fails closed, it never steals. A pid from another host (a shared or network home) or
//   another pid namespace (a container) says nothing about a process here, so that lock is held. A lock with no
//   complete owner record (no pid, empty, half written, a directory, the bare pid of an older release whose process
//   is alive) is never broken; the command fails after the wait and nothing is changed. The two formats older
//   releases wrote (`<pid>\n`, `<pid>:<token>\n`) are judged by their pid alone, and only when the newline is there.
// - Breaking it: only the holder of a breaker named after the stale record's own bytes may remove that lock, and
//   only after the path still holds the same file (device and inode) with the same record. Records carry a random
//   token, so a breaker can never match a later lock, and while it is held nobody else may remove the stale lock;
//   the check and the unlink cannot be split by another waiter. A breaker left by a crash is itself broken the same
//   way, by its owner pid, never by age.
// - Releasing it: only a lock that is still this process's own file (same inode, same record) is removed.
// - Waiting: the deadline is monotonic (performance.now), so a wall clock jump neither ends a wait nor extends it.
//   Waiting longer than ORK_OUTCOMES_LOCK_WAIT_MS (default 5000) fails the command.
//
// `probe` is a test seam: probe.afterJudge() runs after a waiter judged a lock stale and before it takes the breaker,
// probe.beforeBreak() while it holds the breaker just before the unlink, probe.beforeLink() after the record is
// written and before it is linked into place.
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
// Linux: the boot id and the process start time in clock ticks since boot. Neither moves with the wall clock, and
// together they name one process for good. Elsewhere null: no reliable per-process nonce without spawning a program.
function startNonce(pid) {
  if (process.platform !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Field 22 (starttime); the fields after "comm)" start at field 3.
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return /^\d+$/.test(start ?? "") && /^[0-9a-f-]{36}$/.test(boot) ? `${boot}.${start}` : null;
  } catch {
    return null;
  }
}
// The host, as a hash so the record holds no name and no `:`; and on Linux the pid namespace inode, so a pid seen
// from inside a container is never judged against the host's process table (or the other way round).
const hostTag = () => createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
function pidNamespace() {
  if (process.platform !== "linux") return "-";
  try {
    const found = /^pid:\[(\d+)\]$/.exec(readlinkSync("/proc/self/ns/pid"));
    return found ? found[1] : "-";
  } catch {
    return "-";
  }
}
const ownRecord = () => `${process.pid}:${randomUUID()}:${startNonce(process.pid) ?? "-"}:${hostTag()}:${pidNamespace()}\n`;
const UUID_SRC = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FULL_RECORD = new RegExp(`^([1-9]\\d*):${UUID_SRC}:(-|[0-9a-f-]{36}\\.\\d+):([0-9a-f]{16}):(-|\\d+)\\n$`);
const LEGACY_RECORD = new RegExp(`^([1-9]\\d*)(?::${UUID_SRC})?\\n$`);
// "dead" only when the owner is provably gone; anything else is "held".
function ownerState(content) {
  const full = FULL_RECORD.exec(content);
  const legacy = full ? null : LEGACY_RECORD.exec(content);
  if (!full && !legacy) return "held";
  const pid = Number((full ?? legacy)[1]);
  if (!Number.isSafeInteger(pid)) return "held";
  if (full && (full[3] !== hostTag() || full[4] !== pidNamespace())) return "held";
  if (!pidAlive(pid)) return "dead";
  if (full && full[2] !== "-") {
    const now = startNonce(pid);
    if (now !== null && now !== full[2]) return "dead";
  }
  return "held";
}
// The file at `path` and what it says, read through one descriptor: null when there is no file, `content: null` when
// there is something that cannot be read as a regular file (it is never judged).
function readHeld(path) {
  let fd = -1;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) return { content: null };
    return { content: readFileSync(fd, "utf8"), dev: stat.dev, ino: stat.ino };
  } catch (error) {
    return error.code === "ENOENT" ? null : { content: null };
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // already closed
      }
    }
  }
}
// Removes `path` only if it is still the very file `held` describes (same device, inode and record). The caller
// must be the only process entitled to remove that file (its owner, or the holder of its breaker), so nothing can
// replace it between this check and the unlink.
function removeIfSame(path, held) {
  const now = readHeld(path);
  if (now === null || now.content === null || now.content !== held.content || now.dev !== held.dev || now.ino !== held.ino) return false;
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
// A private temp file holding `record`, ready to be linked into place. Returns its path and identity.
function stage(path, record) {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeSync(fd, record);
    const stat = fstatSync(fd, { bigint: true });
    return { temp, held: { content: record, dev: stat.dev, ino: stat.ino } };
  } finally {
    closeSync(fd);
  }
}
function drop(temp) {
  try {
    unlinkSync(temp);
  } catch {
    // already gone
  }
}
// Filesystems that cannot hard-link (some network, FUSE and FAT-style mounts) answer with one of these.
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS", "EMLINK"]);
const cannotLock = () => new Error("outcomes.lock could not be created in the analytics directory; nothing was changed");
// Neither form ever replaces an existing path. Returns the identity of the file now at `path` (this process's own),
// or null when someone else is there.
function linkInto(staged, path) {
  try {
    linkSync(staged.temp, path);
    return staged.held;
  } catch (error) {
    if (error.code === "EEXIST") return null;
    if (!NO_HARD_LINKS.has(error.code)) throw cannotLock();
  }
  // No hard links here: create the path exclusively and write the record into it. Until the write lands a reader
  // sees an empty or partial record, which is never judged dead.
  let fd;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  } catch (error) {
    if (error.code === "EEXIST") return null;
    throw cannotLock();
  }
  try {
    writeSync(fd, staged.held.content);
    const stat = fstatSync(fd, { bigint: true });
    return { content: staged.held.content, dev: stat.dev, ino: stat.ino };
  } catch {
    // Leave nothing half written behind under our name: remove the file we created, then fail.
    closeSync(fd);
    fd = -1;
    try {
      unlinkSync(path);
    } catch {
      // gone already
    }
    throw cannotLock();
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}
const breakerOf = (path, content) => `${path}.break-${createHash("sha256").update(content).digest("hex").slice(0, 32)}`;
// Removes the stale file `held` at `path`, serialized by a breaker named after its record. When that breaker is held
// by a process that is gone, the breaker is broken first, by the same rule. Depth is bounded; past it the caller waits.
function breakStale(path, held, probe, depth = 0) {
  const breaker = breakerOf(path, held.content);
  const staged = stage(breaker, ownRecord());
  try {
    const mine = linkInto(staged, breaker);
    if (!mine) {
      const other = readHeld(breaker);
      if (depth < 4 && other !== null && other.content !== null && ownerState(other.content) === "dead") breakStale(breaker, other, undefined, depth + 1);
      return;
    }
    try {
      if (depth === 0) probe?.beforeBreak?.();
      removeIfSame(path, held);
    } finally {
      removeIfSame(breaker, mine);
    }
  } finally {
    drop(staged.temp);
  }
}
// Breakers left by a crashed waiter (`outcomes.lock.break-*`, the breakers of breakers included) are removed once
// the lock is held, each only when its owner is provably dead, and through the same serialized break.
function sweepBreakers(dir) {
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => /^outcomes\.lock(\.break-[0-9a-f]{32})+$/.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const path = join(dir, name);
      const held = readHeld(path);
      if (held !== null && held.content !== null && ownerState(held.content) === "dead") breakStale(path, held, undefined, 1);
    } catch {
      // Housekeeping only: a sweep that cannot finish (a breaker name too long to nest one level deeper, a full disk)
      // must not fail the command the lock was taken for, and its error text names a path. The next sweep retries.
    }
  }
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function withLock(dir, fn, probe) {
  const lock = join(dir, "outcomes.lock");
  const waitMs = Number(process.env.ORK_OUTCOMES_LOCK_WAIT_MS) || 5000;
  const deadline = performance.now() + waitMs;
  const busy = () => new Error(`another outcomes command holds outcomes.lock; nothing was changed (if no outcomes command is running on any host sharing this directory, remove ${lock})`);
  const staged = stage(lock, ownRecord());
  let mine = null;
  try {
    probe?.beforeLink?.();
    while (!(mine = linkInto(staged, lock))) {
      const held = readHeld(lock);
      if (held === null && performance.now() <= deadline) continue; // released between the link and the read: try again
      if (held === null) throw busy();
      if (held.content !== null && ownerState(held.content) === "dead") {
        probe?.afterJudge?.();
        breakStale(lock, held, probe);
        const after = readHeld(lock);
        if (after === null || after.content !== held.content || after.ino !== held.ino) continue;
      }
      if (performance.now() > deadline) throw busy();
      pause(20);
    }
  } finally {
    drop(staged.temp);
  }
  try {
    sweepBreakers(dir);
    return fn();
  } finally {
    removeIfSame(lock, mine);
  }
}

function lastReceipt(dir) {
  try {
    const lines = (readTrusted(join(dir, "outcomes-consent.jsonl")) ?? "").split("\n").filter((line) => line.trim() !== "");
    return JSON.parse(lines.at(-1) ?? "null");
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// A time the consent flow wrote: an ISO instant that is a real date.
function isoInstant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value;
}

// Recording needs an active grant: the setting says `seats`, and the last receipt is a grant for THIS install
// and for the consent text in force now. Anything else (no receipt, an older text, another install, a
// withdrawal) is not consent, and the grade goes to stdout only.
function activeGrant(dir, setting) {
  if (setting.share !== "seats" || typeof setting.install_id !== "string" || !UUID.test(setting.install_id)) return null;
  // Without O_NOFOLLOW (native Windows) the reader cannot tell a linked receipt from a real one, so no grant is
  // believed. Only the grant is refused: the files are still read, so turning sharing off keeps working.
  if (constants.O_NOFOLLOW === undefined) return null;
  if (!trustedDirectory(dir)) return null;
  const last = lastReceipt(dir);
  if (last === null || typeof last !== "object") return null;
  // The whole grant the consent flow writes, not only the three fields compared before: who (install id), when,
  // which text, what for and how. A receipt missing any of them, or carrying another value, is not a grant.
  if (last.event !== "granted" || last.install_id !== setting.install_id || last.consent_version !== CONSENT_VERSION) return null;
  if (last.purpose !== "skill-outcomes" || last.method !== "tty_typed" || !isoInstant(last.at)) return null;
  return { seat: /^[a-z0-9]{2,6}$/.test(setting.seat ?? "") ? setting.seat : null };
}

// The grant gate refuses a folder that group or world can write. `ensureDir` sets the mode only on a folder it creates,
// so a folder made earlier under a loose umask is tightened here, when the person grants consent in it.
function tightenDirectory(dir) {
  const mode = statSync(dir).mode;
  if (mode & 0o022) chmodSync(dir, mode & 0o7755);
}

// A preexisting outcomes file with loose permissions is tightened before anything is appended to it.
function tightenFile(file) {
  try {
    if (statSync(file).mode & 0o077) chmodSync(file, 0o600);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function commandRecord(options) {
  const skill = options.skill;
  if (!SKILLS.includes(skill)) usage(`--skill must be one of ${SKILLS.join(", ")}`);
  const started = strictMs(options["started-ms"]);
  let graded;
  if (skill === "commit") graded = gradeCommit(typeof options.repo === "string" ? options.repo : null, typeof options.since === "string" ? options.since : null, started);
  else if (skill === "review-pr") graded = gradeReviewPr(options.verdict, options.diff, started);
  else if (skill === "create-pr") graded = gradeCreatePr(options["pr-json"], typeof options.repo === "string" ? options.repo : null, typeof options.since === "string" ? options.since : null, started);
  else graded = gradeWritePrd(options.prd, started);

  const dir = analyticsDir();
  let record = buildRecord(skill, graded, options, null);
  // Off, unreadable, or without an active grant: print the grade and write nothing (no file, no directory).
  // Check for an active grant before touching the directory: a missing or outdated grant takes no lock at all.
  if (activeGrant(dir, readSetting(dir))) {
    ensureDir(dir);
    try {
      withLock(dir, () => {
        const active = activeGrant(dir, readSetting(dir));
        if (!active) return;
        const file = join(dir, "skill-outcomes.jsonl");
        record = buildRecord(skill, graded, options, active);
        ownerAppend(file, `${JSON.stringify(record)}\n`);
      });
    } catch (error) {
      // Nothing was stored, so the grade still goes to stdout (no consent claimed) before the command fails.
      process.stdout.write(`${JSON.stringify(buildRecord(skill, graded, options, null))}\n`);
      throw error;
    }
  }
  if (graded.basis === "caller_supplied") {
    process.stderr.write("note: basis caller_supplied. The recorder did not verify that the PR or review exists; it checked the supplied file and local git only.\n");
  }
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

// Rows recorded under consent are deleted when consent is withdrawn; rows that never carried consent stay.
// A line that is not JSON is kept (it cannot be judged, and it is never sent). When no row has to go the file is
// not touched at all (same inode, same mtime).
function consentedRows(file) {
  const kept = [];
  let total = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    total += 1;
    try {
      if (JSON.parse(line).consent_version != null) continue;
    } catch {
      // keep it
    }
    kept.push(line);
  }
  return { kept, total };
}
function dropConsentedRows(dir) {
  const file = join(dir, "skill-outcomes.jsonl");
  if (!existsSync(file)) return;
  const { kept, total } = consentedRows(file);
  if (kept.length === total) return;
  ownerWrite(`${file}.tmp`, kept.length > 0 ? `${kept.join("\n")}\n` : "");
  renameSync(`${file}.tmp`, file);
}
function hasConsentedRows(dir) {
  const file = join(dir, "skill-outcomes.jsonl");
  if (!existsSync(file)) return false;
  try {
    const { kept, total } = consentedRows(file);
    return kept.length !== total;
  } catch {
    return false;
  }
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
function needsWithdrawal(dir) {
  if (!existsSync(dir)) return false;
  if (["seats", "unreadable"].includes(settingState(dir))) return true;
  const last = lastReceipt(dir);
  if (last && last.event === "granted") return true;
  return hasConsentedRows(dir);
}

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
    process.stdout.write(`${JSON.stringify({ share: current.share, recording: Boolean(activeGrant(dir, current)) })}\n`);
    return;
  }
  if (action !== "set") usage("usage: setting get | setting set off | setting set seats");
  const value = positional[2];
  if (!SETTINGS.includes(value)) usage(`value must be one of ${SETTINGS.join(", ")} (public is not available)`);

  if (value === "off") {
    // Fail closed, in this order, under the lock: stop recording, delete what was recorded under consent, then
    // write the receipt. If the receipt write fails the command exits non-zero, but recording is already off and
    // the rows are gone; running `setting set off` again writes the missing receipt. When nothing needs
    // withdrawing (never opted in, or already withdrawn) nothing is created, locked or rewritten.
    if (needsWithdrawal(dir)) {
      withLock(dir, () => {
        // Replace the setting file whatever state it is in (a temp file renamed over it, so even an unreadable file
        // is replaced); if that fails the command fails and the setting is not reported as off.
        if (["seats", "unreadable"].includes(settingState(dir))) {
          const file = join(dir, "outcomes-setting.json");
          ownerWrite(`${file}.tmp`, `${JSON.stringify({ share: "off", updated: new Date().toISOString() })}\n`);
          renameSync(`${file}.tmp`, file);
        }
        dropConsentedRows(dir);
        ensureWithdrawalReceipt(dir);
      });
    }
    process.stdout.write(`${JSON.stringify({ share: "off" })}\n`);
    return;
  }

  if (activeGrant(dir, current)) {
    process.stdout.write(`${JSON.stringify({ share: "seats", recording: true })}\n`);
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

  // The receipt first, under the lock. If it cannot be written the setting stays as it was and the command
  // fails; a retry starts clean.
  ensureDir(dir);
  tightenDirectory(dir);
  withLock(dir, () => {
    const installId = randomUUID();
    const now = new Date().toISOString();
    ownerAppend(join(dir, "outcomes-consent.jsonl"), `${JSON.stringify({ event: "granted", install_id: installId, at: now, consent_version: CONSENT_VERSION, purpose: "skill-outcomes", method: "tty_typed" })}\n`);
    ownerWrite(join(dir, "outcomes-setting.json"), `${JSON.stringify({ share: "seats", install_id: installId, seat, updated: now })}\n`);
  });
  // What the gate says, not what was meant: `recording` is true only if the grant just written is believed.
  process.stdout.write(`${JSON.stringify({ share: "seats", recording: Boolean(activeGrant(dir, readSetting(dir))) })}\n`);
}

function commandShow() {
  const file = join(analyticsDir(), "skill-outcomes.jsonl");
  process.stdout.write(existsSync(file) ? readFileSync(file, "utf8") : "");
}

// ---- send: DRY RUN ONLY in this release ----
// Prints the exact records that would be sent and sends nothing. There is no network code here and no confirm
// flag. Every row is re-checked against the closed shape below before it is listed, so a row with one extra key
// (a prompt, a path, a gap number) is refused and never printed. A refusal names the line and a fixed reason, never a
// key or a value from the row, and a failure to read prints fixed text, never a path.
//
// WIRE_KEYS is the list of keys that would be sent, defined here on its own and pinned by tests/ci. The local record
// also holds the seat label, a free label a person types at the terminal (2 to 6 lowercase letters or digits, so a
// first name fits): it stays on this machine and is never on the wire. The preview is built from WIRE_KEYS, so a key
// added to the local record later cannot reach it by accident.
export const WIRE_KEYS = ["record_id", "day", "skill", "version", "channel", "outcome", "basis", "grader", "grader_version", "failure_class", "duration_bucket", "harness", "cc_version", "model_family", "consent_version"];
const LOCAL_ONLY_KEYS = ["seat"];
const RECORD_VALUE_CHECKS = {
  record_id: (value) => typeof value === "string" && UUID.test(value),
  day: (value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    // An impossible date is an Invalid Date, and toISOString throws on one: check it first.
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  },
  skill: (value) => SKILLS.includes(value),
  version: (value) => value === null || (typeof value === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-(?:alpha|beta|rc)\.\d{1,3})?$/.test(value)),
  channel: (value) => value === null || value === "stable" || value === "alpha",
  outcome: (value) => ["pass", "fail", "unknown"].includes(value),
  basis: (value) => ["artifact_check", "caller_supplied"].includes(value),
  grader: (value) => value === "code",
  grader_version: (value) => value === GRADER_VERSION,
  failure_class: (value) => value === null || value === "unknown",
  duration_bucket: (value) => value === null || ["<10s", "<1m", "<5m", ">=5m"].includes(value),
  harness: (value) => value === "claude-code" || value === "other",
  cc_version: (value) => value === null || (typeof value === "string" && /^[1-9]\d?\.\d{1,3}\.\d{1,3}$/.test(value)),
  model_family: (value) => value === null || ["opus", "sonnet", "haiku", "fable", "other"].includes(value),
  seat: (value) => typeof value === "string" && /^[a-z0-9]{2,6}$/.test(value),
  consent_version: (value) => typeof value === "string" && /^[0-9a-f]{16}$/.test(value),
};

// Returns null when the row may be listed, else a fixed reason that contains nothing from the row.
export function sendRefusal(row, seenIds) {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return "not_object";
  for (const key of Object.keys(row)) {
    if (!WIRE_KEYS.includes(key) && !LOCAL_ONLY_KEYS.includes(key)) return "extra_key";
  }
  for (const key of WIRE_KEYS) {
    if (!(key in row)) return `missing_key:${key}`;
  }
  if (row.consent_version === null) return "no_consent";
  if (row.consent_version !== CONSENT_VERSION && RECORD_VALUE_CHECKS.consent_version(row.consent_version)) return "consent_version_mismatch";
  for (const key of [...WIRE_KEYS, ...LOCAL_ONLY_KEYS]) {
    if (key in row && !RECORD_VALUE_CHECKS[key](row[key])) return `bad_value:${key}`;
  }
  if (seenIds.has(row.record_id)) return "duplicate_record_id";
  seenIds.add(row.record_id);
  return null;
}

// The listed row: the wire keys only, in wire order.
function wireRow(row) {
  const out = {};
  for (const key of WIRE_KEYS) out[key] = row[key];
  return out;
}

function commandSend(options, positional) {
  if (Object.keys(options).length > 0) {
    process.stderr.write("outcomes send: dry run only. This release sends nothing and has no confirm option.\n");
    process.exit(2);
  }
  if (positional.length > 1) usage("outcomes send takes no arguments: it is a dry run that prints the rows it would send");
  const dir = analyticsDir();
  const noGrant = () => {
    process.stderr.write("outcomes send: no_active_grant. Send needs the seats setting with an active consent receipt.\n");
    process.exit(1);
  };
  if (!activeGrant(dir, readSetting(dir))) noGrant();
  const wouldSend = [];
  const refused = [];
  let granted = true;
  let failure = null;
  try {
    withLock(dir, () => {
      // Re-check under the lock, so a withdrawal that ran in between is honoured and its deleted rows are not listed.
      // (No exit inside the lock: the lock must be released first.)
      if (!activeGrant(dir, readSetting(dir))) {
        granted = false;
        return;
      }
      const file = join(dir, "skill-outcomes.jsonl");
      if (!existsSync(file)) return;
      const text = readTrusted(file);
      if (text === null) throw new Error("rows file not readable");
      const seenIds = new Set();
      text.split("\n").forEach((line, index) => {
        if (line.trim() === "") return;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          refused.push({ line: index + 1, reason: "not_json" });
          return;
        }
        let reason;
        try {
          reason = sendRefusal(row, seenIds);
        } catch {
          // A check that throws refuses its row (fail closed); it must not take the other rows down with it.
          reason = "check_failed";
        }
        if (reason) refused.push({ line: index + 1, reason });
        else wouldSend.push(wireRow(row));
      });
    });
  } catch (error) {
    failure = /^another outcomes command holds/.test(String(error?.message)) ? "lock" : "read";
  }
  if (failure !== null) {
    // Fixed text: a system error message carries the absolute analytics path.
    process.stderr.write(failure === "lock"
      ? "outcomes send: another outcomes command holds the lock. Nothing was sent.\n"
      : "outcomes send: could not read the recorded outcomes. Nothing was sent.\n");
    process.exitCode = 1;
    return;
  }
  if (!granted) noGrant();
  process.stdout.write(`${JSON.stringify({ mode: "dry-run", sent: false, count: wouldSend.length, would_send: wouldSend, refused })}\n`);
  // An exit code, not process.exit: exiting here would cut a long preview off on a pipe.
  if (refused.length > 0) process.exitCode = 1;
}

function main() {
  const { positional, options } = parse(process.argv.slice(2));
  const command = positional[0];
  try {
    if (command === "record") commandRecord(options);
    else if (command === "setting") commandSetting(positional);
    else if (command === "show") commandShow();
    else if (command === "send") commandSend(options, positional);
    else usage("usage: outcomes.mjs record | setting | show | send");
  } catch (error) {
    process.stderr.write(`outcomes: ${error.message}\n`);
    process.exit(1);
  }
}

// Compare real paths: a symlinked path, or /tmp against /private/tmp, must still run the script.
function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMain()) main();
