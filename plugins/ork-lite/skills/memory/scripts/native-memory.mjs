#!/usr/bin/env node
// Native memory files for /ork:memory: remember, search, load, status.
//
// One memory is one markdown file in the Claude Code auto memory directory plus
// one line in that directory's MEMORY.md index. No MCP server is needed.
//
//   node native-memory.mjs remember --name <n> --description <d> [--body <text>]
//        [--type user|feedback|project|reference] [--category <c>] [--success|--failed]
//        [--agent <id>] [--global] [--dir <path>]
//   node native-memory.mjs search <query> [--limit N] [--category c] [--agent a] [--dir <path>]
//   node native-memory.mjs load [--dir <path>]
//   node native-memory.mjs history [--since 7d] [--category c] [--limit N] [--dir <path>]
//   node native-memory.mjs status [--dir <path>]
//
// Output is one JSON object on stdout. Exit 0 ok, 1 refused (says why), 2 bad input.
//
// Where the directory is (VERIFIED, code.claude.com/docs/en/memory and settings-reference):
// `autoMemoryDirectory` in settings, else ~/.claude/projects/<project>/memory/. The default
// project folder for a git repo is the repo's top level with "/" and "." turned into "-"
// (read off a live session: -Users-...-orchestkit for a linked worktree of that repo, so
// worktrees share it; CLAIMED for other layouts).
//
// A file this script writes carries `metadata.writer: ork-memory`. It overwrites only a file
// with that marker; any other file at the path is refused, never replaced.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const WRITER = "ork-memory";
export const TYPES = ["user", "feedback", "project", "reference"];
export const INDEX = "MEMORY.md";
const CATEGORY_TYPE = { preference: "user", reference: "reference" };
const STOP = new Set("a an the of to in on for and or is are was were be we it this that with as by at from use used using".split(" "));

export function projectSlug(path) {
  return path.replace(/[/.]/g, "-");
}

function readJson(p) {
  try { return JSON.parse(readFileSync(p, "utf-8")); } catch { return null; }
}

/** Resolution order: --dir, ORK_MEMORY_DIR, autoMemoryDirectory, the per-project default. */
export function resolveMemoryDir({ dir, global = false, cwd = process.cwd(), env = process.env, home = homedir(), topLevel } = {}) {
  const expand = (p) => (p.startsWith("~/") ? join(home, p.slice(2)) : p);
  if (global) return env.ORK_MEMORY_GLOBAL_DIR ? expand(env.ORK_MEMORY_GLOBAL_DIR) : join(home, ".claude", "memory");
  if (dir) return resolve(expand(dir));
  if (env.ORK_MEMORY_DIR) return resolve(expand(env.ORK_MEMORY_DIR));
  for (const f of [join(cwd, ".claude", "settings.local.json"), join(cwd, ".claude", "settings.json"), join(home, ".claude", "settings.json")]) {
    const v = readJson(f)?.autoMemoryDirectory;
    if (typeof v === "string" && v) return resolve(expand(v));
  }
  let top = topLevel;
  if (!top) {
    try {
      const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      top = common.replace(/\/\.git\/?$/, "");
    } catch { top = cwd; }
  }
  return join(home, ".claude", "projects", projectSlug(top), "memory");
}

export function slugify(name) {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return s || "memory";
}

export function pickType({ type, category, outcome }) {
  if (type) {
    if (!TYPES.includes(type)) throw new Error(`type must be one of ${TYPES.join(", ")}`);
    return type;
  }
  if (outcome === "failed") return "feedback";
  return CATEGORY_TYPE[category] ?? "project";
}

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

export function buildMemoryFile({ name, description, body = "", type, category, outcome, agent }) {
  const meta = [`  type: ${type}`, `  writer: ${WRITER}`];
  if (category) meta.push(`  category: ${oneLine(category)}`);
  if (outcome) meta.push(`  outcome: ${outcome}`);
  if (agent) meta.push(`  agent: ${oneLine(agent)}`);
  const text = oneLine(body) === oneLine(description) ? "" : body.trim();
  return `---\nname: ${type}_${slugify(name)}\ndescription: ${oneLine(description)}\nmetadata:\n${meta.join("\n")}\n---\n\n${text || oneLine(description)}\n`;
}

export function parseMemoryFile(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\s*)([a-z_]+):\s*(.*)$/);
    if (kv) meta[kv[2]] = kv[3];
  }
  return { meta, body: m[2].trim() };
}

export function tokens(s) {
  return new Set(oneLine(s).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t)));
}

export function overlap(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const t of A) if (B.has(t)) n += 1;
  return n / Math.min(A.size, B.size);
}

export function indexLine(file, title, hook) {
  const h = oneLine(hook);
  const t = oneLine(title);
  const line = `- [${t}](${file}) · ${h}`;
  return line.length > 150 ? `${line.slice(0, 147)}...` : line;
}

/** Add or replace the one line that links `file`. Other lines and their order stay as they are. */
export function upsertIndexLine(indexText, file, line) {
  const lines = indexText === "" ? [] : indexText.replace(/\n$/, "").split("\n");
  const at = lines.findIndex((l) => l.includes(`](${file})`));
  if (at >= 0) lines[at] = line;
  else lines.push(line);
  return `${lines.join("\n")}\n`;
}

export function listMemories(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== INDEX && f !== "MEMORY-ARCHIVE.md")
    .map((f) => {
      const p = join(dir, f);
      const text = readFileSync(p, "utf-8");
      const { meta, body } = parseMemoryFile(text);
      return { file: f, path: p, name: meta.name ?? basename(f, ".md"), description: meta.description ?? "", type: meta.type ?? "", category: meta.category ?? "", agent: meta.agent ?? "", outcome: meta.outcome ?? "", writer: meta.writer ?? "", body, mtime: statSync(p).mtimeMs };
    });
}

export function findDuplicates(dir, { name, description, file }, threshold = 0.6) {
  const probe = `${name} ${description}`;
  return listMemories(dir)
    .map((m) => ({ file: m.file, score: overlap(probe, `${m.name} ${m.description}`) }))
    .filter((m) => m.score >= threshold && m.file !== file)
    .sort((a, b) => b.score - a.score);
}

export function remember(opts) {
  const { name, description, body = "", category, outcome, agent } = opts;
  if (!name || !oneLine(name)) return { ok: false, code: 2, error: "name is required" };
  if (!description || !oneLine(description)) return { ok: false, code: 2, error: "description is required (one line, what a future session should know)" };
  if (opts.success && opts.failed) return { ok: false, code: 2, error: "both --success and --failed: say which one" };
  const out = opts.failed ? "failed" : opts.success ? "success" : outcome;
  let type;
  try { type = pickType({ type: opts.type, category, outcome: out }); } catch (e) { return { ok: false, code: 2, error: e.message }; }
  const dir = resolveMemoryDir(opts);
  const file = `${type}_${slugify(name)}.md`;
  const path = join(dir, file);
  const dupes = findDuplicates(dir, { name: `${type}_${name}`, description, file });
  if (existsSync(path)) {
    const { meta } = parseMemoryFile(readFileSync(path, "utf-8"));
    if (meta.writer !== WRITER) {
      return { ok: false, code: 1, refused: "not-ours", error: `${path} exists and was not written by ${WRITER}; not overwritten. Pick another name or edit it by hand.` };
    }
  } else if (dupes.length && !opts.force) {
    return { ok: false, code: 1, refused: "duplicate", duplicates: dupes, error: `looks like ${dupes[0].file} (${Math.round(dupes[0].score * 100)}% overlap). Update that one, or pass --force to write a new file.` };
  }
  const existed = existsSync(path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, buildMemoryFile({ name, description, body, type, category, outcome: out, agent }), "utf-8");
  const idxPath = join(dir, INDEX);
  const idx = existsSync(idxPath) ? readFileSync(idxPath, "utf-8") : "";
  writeFileSync(idxPath, upsertIndexLine(idx, file, indexLine(file, name, description)), "utf-8");
  return { ok: true, code: 0, action: existed ? "updated" : "created", dir, file, path, type, outcome: out ?? null, note: "A new memory file is not in this session's prompt until the conversation is cleared or compacted; /ork:memory search reads it now." };
}

export function search(opts) {
  const dir = resolveMemoryDir(opts);
  const q = oneLine(opts.query);
  const limit = Number.isFinite(opts.limit) ? opts.limit : 10;
  if (!q) {
    const recent = listMemories(dir).sort((a, b) => b.mtime - a.mtime).slice(0, limit);
    return { ok: true, code: 0, dir, query: "", results: recent.map(shape) };
  }
  const qt = tokens(q);
  const hits = listMemories(dir)
    .filter((m) => (!opts.category || m.category === opts.category) && (!opts.agent || m.agent === opts.agent))
    .map((m) => {
      const head = tokens(`${m.name} ${m.description}`);
      const rest = tokens(m.body);
      let score = 0;
      for (const t of qt) score += (head.has(t) ? 2 : 0) + (rest.has(t) ? 1 : 0);
      return { m, score };
    })
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || b.m.mtime - a.m.mtime)
    .slice(0, limit);
  return { ok: true, code: 0, dir, query: q, results: hits.map((h) => ({ ...shape(h.m), score: h.score })) };
}

/** Newest first, with the file's modified date. `since` is a number of days like "7d" or "7". */
export function history(opts) {
  const dir = resolveMemoryDir(opts);
  const days = opts.since === undefined ? null : Number(String(opts.since).replace(/d$/i, ""));
  if (days !== null && !Number.isFinite(days)) return { ok: false, code: 2, error: 'since must look like "7d"' };
  const cutoff = days === null ? 0 : (opts.now ?? Date.now()) - days * 86400000;
  const rows = listMemories(dir)
    .filter((m) => m.mtime >= cutoff && (!opts.category || m.category === opts.category))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, Number.isFinite(opts.limit) ? opts.limit : 20)
    .map((m) => ({ ...shape(m), date: new Date(m.mtime).toISOString().slice(0, 10) }));
  return { ok: true, code: 0, dir, results: rows };
}

const shape = (m) => ({ file: m.file, name: m.name, type: m.type, category: m.category, outcome: m.outcome, description: m.description });

export function load(opts) {
  const dir = resolveMemoryDir(opts);
  const idxPath = join(dir, INDEX);
  return { ok: true, code: 0, dir, index: existsSync(idxPath) ? readFileSync(idxPath, "utf-8") : "", count: listMemories(dir).length };
}

export function status(opts) {
  const dir = resolveMemoryDir(opts);
  const mems = listMemories(dir);
  const idxPath = join(dir, INDEX);
  const idx = existsSync(idxPath) ? readFileSync(idxPath, "utf-8") : "";
  const indexed = new Set([...idx.matchAll(/\]\(([^)]+\.md)\)/g)].map((m) => m[1]));
  const files = new Set(mems.map((m) => m.file));
  const byType = {};
  for (const m of mems) byType[m.type || "untyped"] = (byType[m.type || "untyped"] ?? 0) + 1;
  const bytes = Buffer.byteLength(idx);
  return {
    ok: true, code: 0, dir, exists: existsSync(dir), files: mems.length, byType,
    indexBytes: bytes, indexLines: idx === "" ? 0 : idx.replace(/\n$/, "").split("\n").length,
    // Claude Code loads the first 200 lines or 25KB of MEMORY.md at session start (CLAIMED, docs mirror).
    overBudget: bytes > 25 * 1024 || (idx ? idx.split("\n").length : 0) > 200,
    filesNotIndexed: [...files].filter((f) => !indexed.has(f)),
    indexedButMissing: [...indexed].filter((f) => !files.has(f)),
    ownedByUs: mems.filter((m) => m.writer === WRITER).length,
  };
}

function parseArgs(argv) {
  const o = { _: [] };
  const val = new Set(["name", "description", "body", "type", "category", "agent", "dir", "limit", "since"]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (val.has(k)) { o[k] = argv[i + 1]; i += 1; } else o[k] = true;
    } else o._.push(a);
  }
  if (o.limit !== undefined) o.limit = Number(o.limit);
  return o;
}

export function main(argv) {
  const o = parseArgs(argv);
  const verb = o._[0];
  let r;
  if (verb === "remember") r = remember(o);
  else if (verb === "search") r = search({ ...o, query: o._.slice(1).join(" ") });
  else if (verb === "load") r = load(o);
  else if (verb === "history") r = history(o);
  else if (verb === "status") r = status(o);
  else r = { ok: false, code: 2, error: "usage: native-memory.mjs remember|search|load|history|status ..." };
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  return r.code;
}

// Node resolves linked directories in the module URL but can leave argv unchanged.
function isMain(path) {
  if (!path) return false;
  const same = (p) => import.meta.url === pathToFileURL(p).href;
  if (same(path)) return true;
  try { return same(realpathSync(path)); } catch { return false; }
}

if (isMain(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
