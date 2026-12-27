// OrchestKit Hooks - skill bundle
// ork-build-id: f4a2c2442fdc7025


// src/lib/output.ts
function outputSilentSuccess() {
	return { continue: true, suppressOutput: true };
}
function outputDeny(reason) {
	return {
		continue: true,
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason: reason
		}
	};
}
function fnv1aHash(str) {
	let hash = 2166136261;
	for (let i = 0; i < str.length; i++) {
		hash ^= str.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

// src/lib/env.ts
import { existsSync as existsSync2, statSync as statSync2 } from "node:fs";
import { join as join3 } from "node:path";

// src/lib/paths.ts
import os from "node:os";
import path from "node:path";

// src/lib/safe-fs.ts
import { mkdirSync as nodeMkdirSync } from "node:fs";
function looksLikePath(p) {
	if (typeof p !== "string" || p.length === 0) return false;
	if (p.startsWith("{") || p.startsWith("[")) return false;
	if (p.includes("\0")) return false;
	return true;
}
function safeMkdirSync(path2, options) {
	if (!looksLikePath(path2)) {
		process.stderr.write(
			`[orchestkit] safeMkdirSync refused suspicious path (likely JSON leak): ${JSON.stringify(path2).slice(0, 120)}
`
		);
		return void 0;
	}
	return nodeMkdirSync(path2, options);
}

// src/lib/paths.ts
function getHomeDir() {
	return process.env.HOME || process.env.USERPROFILE || os.homedir();
}
function stripJsonLeak(value, fallback = ".") {
	if (!value) return fallback;
	if (value.startsWith("{") || value.startsWith("[")) return fallback;
	return value;
}
function getProjectDir() {
	return stripJsonLeak(process.env.CLAUDE_PROJECT_DIR);
}
function safeProjectDir(candidate) {
	if (candidate && !candidate.startsWith("{") && !candidate.startsWith("[")) {
		return candidate;
	}
	const env = stripJsonLeak(process.env.CLAUDE_PROJECT_DIR, "");
	if (env) return env;
	return process.cwd();
}
function getPluginRoot() {
	const pluginRoot = stripJsonLeak(process.env.CLAUDE_PLUGIN_ROOT, "");
	if (pluginRoot) return pluginRoot;
	return getProjectDir();
}
function getPluginDataDir() {
	return process.env.CLAUDE_PLUGIN_DATA || null;
}
function getLogDir() {
	if (process.env.CLAUDE_PLUGIN_ROOT) {
		return path.join(getHomeDir(), ".claude", "logs", "ork");
	}
	return path.join(getProjectDir(), ".claude", "logs");
}

// src/lib/session-id-generator.ts
import { createHash } from "node:crypto";
import { existsSync, readFileSync as readFileSync2 } from "node:fs";

// src/lib/atomic-write.ts
import { writeFileSync, renameSync, mkdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
function atomicWriteSync(filePath, data, encoding = "utf8") {
	const tmpPath = `${filePath}.tmp.${process.pid}`;
	const dir = dirname(filePath);
	mkdirSync(dir, { recursive: true });
	try {
		writeFileSync(tmpPath, data, encoding);
		renameSync(tmpPath, filePath);
	} catch (err) {
		try {
			unlinkSync(tmpPath);
		} catch {
		}
		throw err;
	}
}

// src/lib/session-id-generator.ts
import { join as join2, basename } from "node:path";

// src/lib/git-head.ts
import { readFileSync, statSync } from "node:fs";
import { dirname as dirname2, join, resolve } from "node:path";
function findGitEntry(start) {
	let repoDir = resolve(start);
	for (; ; ) {
		try {
			return { repoDir, stat: statSync(join(repoDir, ".git")) };
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
			const parent = dirname2(repoDir);
			if (parent === repoDir) throw error;
			repoDir = parent;
		}
	}
}
function readBranchFromHead(dir) {
	const { repoDir, stat } = findGitEntry(dir);
	let gitDir = join(repoDir, ".git");
	if (stat.isFile()) {
		const pointer = readFileSync(gitDir, "utf8");
		const m = pointer.match(/^gitdir:\s*(.+)\s*$/m);
		if (!m) throw new Error("malformed .git pointer file");
		gitDir = resolve(repoDir, m[1].trim());
	}
	const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
	const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/);
	return ref ? ref[1] : "";
}

// src/lib/session-id-generator.ts
var MAX_PROJECT_LENGTH = 20;
var MAX_BRANCH_LENGTH = 15;
var SAFE_CHARS = /[^a-z0-9-]/g;
function getProjectName(projectDir) {
	const dir = safeProjectDir(projectDir);
	const name = basename(dir);
	return sanitizeName(name, MAX_PROJECT_LENGTH);
}
function getGitBranchForSession(projectDir) {
	if (process.env.ORCHESTKIT_SESSION_BRANCH) {
		return process.env.ORCHESTKIT_SESSION_BRANCH;
	}
	const dir = safeProjectDir(projectDir);
	try {
		const branch = readBranchFromHead(dir);
		const sanitized = sanitizeName(branch || "detached", MAX_BRANCH_LENGTH);
		process.env.ORCHESTKIT_SESSION_BRANCH = sanitized;
		return sanitized;
	} catch {
		return "nobranch";
	}
}
function formatDateComponent(date) {
	const d = date || /* @__PURE__ */ new Date();
	const month = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${month}${day}`;
}
function formatTimeComponent(date) {
	const d = date || /* @__PURE__ */ new Date();
	const hours = String(d.getHours()).padStart(2, "0");
	const minutes = String(d.getMinutes()).padStart(2, "0");
	return `${hours}${minutes}`;
}
function generateShortHash() {
	const entropy = `${process.pid}-${Date.now()}-${Math.random()}`;
	return createHash("sha256").update(entropy).digest("hex").slice(0, 4);
}
function sanitizeName(name, maxLength) {
	return name.toLowerCase().replace(SAFE_CHARS, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, maxLength);
}
function generateSmartSessionId(projectDir, date) {
	const project = getProjectName(projectDir);
	const branch = getGitBranchForSession(projectDir);
	const dateStr = formatDateComponent(date);
	const timeStr = formatTimeComponent(date);
	const hash = generateShortHash();
	return `${project}-${branch}-${dateStr}-${timeStr}-${hash}`;
}
function getCachedSessionId(projectDir) {
	const dir = safeProjectDir(projectDir);
	const cachePath = join2(dir, ".instance", "session-id.json");
	if (!existsSync(cachePath)) {
		return void 0;
	}
	try {
		const data = JSON.parse(readFileSync2(cachePath, "utf8"));
		if (data.session_id && data.created_at) {
			const age = Date.now() - new Date(data.created_at).getTime();
			const maxAge = 24 * 60 * 60 * 1e3;
			if (age < maxAge) {
				return data.session_id;
			}
		}
	} catch {
	}
	return void 0;
}
function cacheSessionId(sessionId, projectDir) {
	const dir = safeProjectDir(projectDir);
	const instanceDir = join2(dir, ".instance");
	const cachePath = join2(instanceDir, "session-id.json");
	try {
		if (!existsSync(instanceDir)) {
			safeMkdirSync(instanceDir, { recursive: true });
		}
		atomicWriteSync(cachePath, JSON.stringify({
			session_id: sessionId,
			created_at: (/* @__PURE__ */ new Date()).toISOString()
		}, null, 2));
	} catch {
	}
}
function getOrGenerateSessionId(projectDir) {
	if (process.env.CLAUDE_SESSION_ID) {
		return process.env.CLAUDE_SESSION_ID;
	}
	const cached = getCachedSessionId(projectDir);
	if (cached) {
		return cached;
	}
	const newId = generateSmartSessionId(projectDir);
	cacheSessionId(newId, projectDir);
	return newId;
}

// src/lib/env.ts
function getLogDir2() {
	return getLogDir();
}
function getProjectDir2() {
	return getProjectDir();
}
function getPluginRoot2() {
	return getPluginRoot();
}
function getPluginDataDir2() {
	return getPluginDataDir();
}
function getSessionId() {
	return getOrGenerateSessionId();
}
var branchCacheByDir = /* @__PURE__ */ new Map();
function getCachedBranch(projectDir) {
	const dir = projectDir || getProjectDir2();
	const isProjectDir = dir === getProjectDir2();
	if (process.env.ORCHESTKIT_BRANCH && isProjectDir) {
		return process.env.ORCHESTKIT_BRANCH;
	}
	const cached = branchCacheByDir.get(dir);
	if (cached !== void 0) {
		return cached;
	}
	try {
		const branch = readBranchFromHead(dir);
		branchCacheByDir.set(dir, branch);
		if (isProjectDir) {
			process.env.ORCHESTKIT_BRANCH = branch;
		}
		return branch;
	} catch {
		return "unknown";
	}
}
function isGitWorktree(projectDir) {
	if (process.env.ORCHESTKIT_IS_WORKTREE !== void 0) {
		return process.env.ORCHESTKIT_IS_WORKTREE === "1";
	}
	try {
		const dir = projectDir || getProjectDir2();
		const gitPath = join3(dir, ".git");
		const stat = statSync2(gitPath);
		const isWorktree = stat.isFile();
		process.env.ORCHESTKIT_IS_WORKTREE = isWorktree ? "1" : "0";
		return isWorktree;
	} catch {
		process.env.ORCHESTKIT_IS_WORKTREE = "0";
		return false;
	}
}
function getLogLevel() {
	if (process.env.ORCHESTKIT_LOG_LEVEL) {
		return process.env.ORCHESTKIT_LOG_LEVEL;
	}
	if (process.env.CLAUDE_DEBUG) {
		return "debug";
	}
	if (process.env.ORK_DEBUG) {
		return "debug";
	}
	try {
		const flagPath = join3(
			process.env.HOME || process.env.USERPROFILE || "",
			".claude",
			"logs",
			"ork",
			"debug-mode.flag"
		);
		if (existsSync2(flagPath)) {
			return "debug";
		}
	} catch {
	}
	return "info";
}
function shouldLog(level) {
	const levels = ["debug", "info", "warn", "error"];
	return levels.indexOf(level) >= levels.indexOf(getLogLevel());
}

// src/lib/log.ts
import { existsSync as existsSync3, statSync as statSync3, renameSync as renameSync2, mkdirSync as mkdirSync3, readSync, readFileSync as readFileSync3 } from "node:fs";
import { join as join4 } from "node:path";

// src/lib/analytics-buffer.ts
import { appendFileSync, mkdirSync as mkdirSync2 } from "node:fs";
import { dirname as dirname3 } from "node:path";
var buffer = [];
var flushing = false;
var handlersRegistered = false;
function bufferWrite(filePath, content) {
	buffer.push({ filePath, content });
	ensureHandlers();
}
function flush() {
	if (flushing || buffer.length === 0) return;
	flushing = true;
	const grouped = /* @__PURE__ */ new Map();
	for (const entry of buffer) {
		const arr = grouped.get(entry.filePath);
		if (arr) {
			arr.push(entry.content);
		} else {
			grouped.set(entry.filePath, [entry.content]);
		}
	}
	for (const [path2, contents] of grouped) {
		try {
			mkdirSync2(dirname3(path2), { recursive: true });
			appendFileSync(path2, contents.join(""));
		} catch {
		}
	}
	buffer.length = 0;
	flushing = false;
}
function ensureHandlers() {
	if (handlersRegistered) return;
	handlersRegistered = true;
	process.on("exit", flush);
	process.on("SIGTERM", () => {
		flush();
		process.exit(0);
	});
	process.on("SIGINT", () => {
		flush();
		process.exit(0);
	});
}

// src/lib/log.ts
var LOG_ROTATION_MAX_SIZE = 200 * 1024;
var PERMISSION_LOG_MAX_SIZE = 100 * 1024;
function rotateLogFile(logFile, maxSize) {
	if (!existsSync3(logFile)) return;
	try {
		const stats = statSync3(logFile);
		if (stats.size > maxSize) {
			const rotated = `${logFile}.old.${(/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-")}`;
			renameSync2(logFile, rotated);
		}
	} catch {
	}
}
function ensureDir(dir) {
	if (!existsSync3(dir)) {
		mkdirSync3(dir, { recursive: true });
	}
}
function logHook(hookName, message, level = "info") {
	if (!shouldLog(level)) {
		return;
	}
	const logDir = getLogDir2();
	const logFile = `${logDir}/hooks.log`;
	try {
		ensureDir(logDir);
		rotateLogFile(logFile, LOG_ROTATION_MAX_SIZE);
		const timestamp = (/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19);
		bufferWrite(logFile, `[${timestamp}] [${level.toUpperCase()}] [${hookName}] ${message}
`);
	} catch {
	}
}
function logPermissionFeedback(decision, reason, input) {
	const logDir = getLogDir2();
	const logFile = `${logDir}/permission-feedback.log`;
	try {
		ensureDir(logDir);
		rotateLogFile(logFile, PERMISSION_LOG_MAX_SIZE);
		const timestamp = (/* @__PURE__ */ new Date()).toISOString();
		const toolName = input?.tool_name || process.env.HOOK_TOOL_NAME || "unknown";
		const sessionId = input?.session_id || getSessionId();
		bufferWrite(
			logFile,
			`${timestamp} | ${decision} | ${reason} | tool=${toolName} | session=${sessionId}
`
		);
	} catch {
	}
}
function writeRulesFile(rulesDir, filename, content, hookName) {
	const filePath = join4(rulesDir, filename);
	if (existsSync3(filePath)) {
		try {
			const existing = readFileSync3(filePath, "utf8");
			if (fnv1aHash(existing) === fnv1aHash(content)) {
				logHook(hookName, `Rules file ${filename} unchanged, skipping write`);
				return false;
			}
		} catch {
		}
	}
	if (!existsSync3(rulesDir)) {
		mkdirSync3(rulesDir, { recursive: true });
	}
	atomicWriteSync(filePath, content);
	logHook(hookName, `Wrote rules file: ${filePath}`);
	return true;
}

// src/lib/context.ts
function buildContext() {
	const projectDir = getProjectDir2();
	return {
		projectDir,
		logDir: getLogDir2(),
		pluginRoot: getPluginRoot2(),
		pluginDataDir: getPluginDataDir2(),
		sessionId: getSessionId(),
		branch: getCachedBranch(projectDir),
		isWorktree: isGitWorktree(projectDir),
		logLevel: getLogLevel(),
		log: logHook,
		logPermission: logPermissionFeedback,
		writeRules: writeRulesFile,
		shouldLog
	};
}
var _noop = () => {
};
var NOOP_CTX = {
	projectDir: safeProjectDir(),
	logDir: "",
	pluginRoot: "",
	pluginDataDir: null,
	sessionId: "",
	branch: "",
	isWorktree: false,
	logLevel: "warn",
	log: _noop,
	logPermission: _noop,
	writeRules: (() => false),
	shouldLog: ((_level) => false)
};

// src/lib/review-opt-in.ts
import { closeSync, fstatSync, openSync, readSync as readSync2 } from "node:fs";
var MAX_BYTES = 32 * 1024 * 1024;
function readTail(path2) {
	let fd = null;
	try {
		fd = openSync(path2, "r");
		const size = fstatSync(fd).size;
		const len = Math.min(size, MAX_BYTES);
		const buf = Buffer.alloc(len);
		if (readSync2(fd, buf, 0, len, size - len) !== len) return null;
		return buf.toString("utf8");
	} catch {
		return null;
	} finally {
		if (fd !== null) closeSync(fd);
	}
}
function blocks(content) {
	return Array.isArray(content) ? content.filter((b) => b && typeof b === "object") : [];
}
function isChild(input) {
	return Boolean(input.agent_id || input.parent_agent_id || input.agent_transcript_path) || /(?:^|[\\/])(?:subagents[\\/]|agent-[^\\/]+\.jsonl$)/i.test(input.transcript_path ?? "");
}
function hasCallRow(text, toolId) {
	const at = text.lastIndexOf(`"id":${JSON.stringify(toolId)}`);
	if (at < 0) return false;
	const end = text.indexOf("\n", at);
	try {
		JSON.parse(text.slice(text.lastIndexOf("\n", at) + 1, end < 0 ? void 0 : end));
		return true;
	} catch {
		return false;
	}
}
var ROW_WAIT_MS = 1500;
var ROW_POLL_MS = 50;
function waitForCallRow(input) {
	const { transcript_path: path2, tool_use_id: toolId } = input;
	if (!path2 || !toolId || isChild(input)) return;
	const deadline = Date.now() + ROW_WAIT_MS;
	for (; ; ) {
		const text = readTail(path2);
		if (text === null || hasCallRow(text, toolId) || Date.now() >= deadline) return;
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ROW_POLL_MS);
	}
}
function* callChain(path2, toolId, purpose) {
	if (!path2 || !toolId) return;
	const text = readTail(path2);
	if (text === null) return;
	const rows = /* @__PURE__ */ new Map();
	let start;
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let row;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		if (!row || typeof row.uuid !== "string" || !row.uuid) continue;
		if (rows.has(row.uuid)) return;
		rows.set(row.uuid, { row, index: rows.size });
		if (row.type !== "assistant") continue;
		for (const block of blocks(row.message?.content)) {
			if (block.type !== "tool_use" || block.id !== toolId) continue;
			if (start) return;
			start = row.uuid;
		}
	}
	if (!start) return;
	let current = rows.get(start);
	const session = current?.row.sessionId;
	while (current) {
		const { row, index } = current;
		if (row.isSidechain || row.agentId || session && row.sessionId && row.sessionId !== session) return;
		let parent = row.parentUuid;
		if (row.subtype === "compact_boundary") {
			if (purpose === "post" || row.type !== "system" || parent !== null) return;
			parent = row.logicalParentUuid;
		}
		yield row;
		if (typeof parent !== "string") return;
		current = rows.get(parent);
		if (!current || current.index >= index) return;
	}
}
var TYPED = /^(?:<command-message>[^<]*<\/command-message>\n)?<command-name>\/ork:review-pr<\/command-name>(?:\n?<command-args>([\s\S]*)<\/command-args>)?\s*$/;
function typedArgs(row) {
	const message = row.message;
	if (row.type !== "user" || row.isMeta || row.isSynthetic || row.isCompactSummary || row.sourceToolUseID || row.source_tool_use_id || message?.role !== "user" || typeof message.content !== "string") return null;
	if (row.pastedContents && Object.keys(row.pastedContents).length) return null;
	const match = message.content.match(TYPED);
	return match ? (match[1] ?? "").split(/\s+/).filter(Boolean) : null;
}
function chainUserCommandArgs(path2, toolId) {
	for (const row of callChain(path2, toolId, "post")) {
		if (row.isCompactSummary) return null;
		if (row.type !== "user" || row.isMeta) continue;
		const content = row.message?.content;
		if (Array.isArray(content) && content.length && content.every((b) => b?.type === "tool_result")) continue;
		return typedArgs(row);
	}
	return null;
}
var REVIEW_COMMAND = /<command-name>\s*\/?(?:ork:)?review-pr\s*<\/command-name>|^\s*\/(?:ork:)?review-pr(?:\s|$)/;
var REVIEW_BODY = /^Base directory for this skill:[^\r\n]*[\\/]review-pr[\\/]?\s*$/m;
function blockText(content) {
	if (typeof content === "string") return content;
	return blocks(content).filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("");
}
var REVIEW_SKILL = /(?:^|:)review-pr$/;
function startsReview(block) {
	const skill = block.input?.skill;
	return block.type === "tool_use" && block.name === "Skill" && typeof skill === "string" && REVIEW_SKILL.test(skill);
}
function reviewGateEvent(input) {
	const path2 = input.transcript_path;
	if (!path2 || isChild(input)) return "none";
	let pendingBody = false;
	for (const row of callChain(path2, input.tool_use_id, "gate")) {
		if (pendingBody && (row.isCompactSummary || row.subtype === "compact_boundary")) return "arm";
		if (row.isCompactSummary) continue;
		const content = row.message?.content;
		if (row.type === "assistant" && blocks(content).some((b) => startsReview(b) && b.id !== input.tool_use_id)) return "arm";
		if (row.type === "user") {
			const args = typedArgs(row);
			if (args?.length === 1 && args[0] === "--done") return "release";
			const text = blockText(content);
			if (args || REVIEW_COMMAND.test(text)) return "arm";
			if (blocks(content).some((b) => b.type === "tool_result" && REVIEW_BODY.test(blockText(b.content)))) return "arm";
			if (REVIEW_BODY.test(text) || row.isMeta && /^# Review PR\s*$/m.test(text)) {
				if (pendingBody || row.sourceToolUseID || row.source_tool_use_id) return "arm";
				pendingBody = true;
				continue;
			}
		}
		if (pendingBody && !row.isMeta) return "arm";
	}
	return pendingBody ? "arm" : "none";
}

// src/skill/review-post-gate.ts
import { tmpdir } from "node:os";
import { posix as posix4 } from "node:path";

// src/lib/git-config-programs.ts
import { execFileSync } from "node:child_process";
import { existsSync as existsSync4 } from "node:fs";
import { isAbsolute, join as join5 } from "node:path";
var GIT_PROGRAM_KEYS = /^(core\.fsmonitor|diff\.external|diff\..+\.(textconv|command)|filter\..+\.(clean|smudge|process)|log\.showsignature|gpg\.program|gpg\..+\.program|hook\..+\.command)$/;
var GIT_FALSE = /^(false|no|off|0)$/i;
var GIT_REPO_SCOPES = /* @__PURE__ */ new Set(["local", "worktree", "command"]);
var BOOLEAN_KEYS = /* @__PURE__ */ new Set(["core.fsmonitor", "log.showsignature"]);
function gitConfigPrograms(cwd) {
	let out = "";
	try {
		out = execFileSync("git", ["-C", cwd || ".", "config", "--list", "--includes", "--show-scope", "-z"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 3e3
		});
	} catch (err) {
		const e = err;
		if (e.status === 128 && /cannot change to/i.test(String(e.stderr ?? ""))) return [];
		return null;
	}
	const keys = [];
	const parts = out.split("\0");
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const scope = parts[i];
		const entry = parts[i + 1];
		const nl = entry.indexOf("\n");
		const key2 = nl < 0 ? entry : entry.slice(0, nl);
		const value = nl < 0 ? "" : entry.slice(nl + 1).trim();
		if (!GIT_REPO_SCOPES.has(scope) || !GIT_PROGRAM_KEYS.test(key2)) continue;
		if (BOOLEAN_KEYS.has(key2) && GIT_FALSE.test(value)) continue;
		if (!keys.includes(key2)) keys.push(key2);
	}
	let hooks2 = "";
	try {
		hooks2 = execFileSync("git", ["-C", cwd || ".", "rev-parse", "--path-format=absolute", "--git-path", "hooks"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 3e3
		}).trim();
	} catch (err) {
		const e = err;
		if (e.status === 128 && /not a git repository/i.test(String(e.stderr ?? ""))) return keys;
		return null;
	}
	if (!hooks2 || !isAbsolute(hooks2)) return null;
	if (existsSync4(join5(hooks2, "post-index-change"))) keys.push("hooks/post-index-change");
	return keys;
}

// src/lib/real-path.ts
import { lstatSync, readlinkSync, realpathSync, statSync as statSync4 } from "node:fs";
import { posix } from "node:path";
var FIRMLINK = /^\/system\/volumes\/data(?=\/)/i;
function walk(p, budget) {
	let cur = "/";
	for (const name of p.split("/")) {
		if (name === "" || name === ".") continue;
		if (name === "..") {
			cur = posix.dirname(cur);
			continue;
		}
		const next = posix.join(cur, name);
		let link = null;
		try {
			if (lstatSync(next).isSymbolicLink()) link = readlinkSync(next);
		} catch {
		}
		if (link !== null) {
			if (budget.links <= 0) throw new Error(`too many links in ${p}`);
			budget.links -= 1;
			cur = walk(link.startsWith("/") ? link : `${cur}/${link}`, budget);
		} else {
			cur = next;
		}
	}
	return cur;
}
function realPath(p) {
	const walked = walk(p.replace(FIRMLINK, ""), { links: 40 });
	const parts = walked.split("/");
	for (let i = parts.length; i > 1; i -= 1) {
		const head = parts.slice(0, i).join("/") || "/";
		try {
			const real = realpathSync.native(head).replace(FIRMLINK, "");
			const tail = parts.slice(i).join("/");
			return tail ? posix.join(real, tail) : real;
		} catch {
		}
	}
	return walked.replace(FIRMLINK, "");
}
function hasLink(p, skip = 1) {
	const names = posix.normalize(p).split("/").filter((n) => n !== "");
	let cur = "";
	for (let i = 0; i < names.length; i += 1) {
		cur = `${cur}/${names[i]}`;
		if (i < skip) continue;
		try {
			if (lstatSync(cur).isSymbolicLink()) return true;
		} catch {
			return false;
		}
	}
	return false;
}
function linkCount(p) {
	try {
		return statSync4(p).nlink;
	} catch (err) {
		const code = err.code;
		return code === "ENOENT" || code === "ENOTDIR" ? 0 : Number.POSITIVE_INFINITY;
	}
}

// src/lib/repo-root.ts
import { existsSync as existsSync5 } from "node:fs";
import { posix as posix2 } from "node:path";
var key = (d) => posix2.normalize(d).replace(/\/+$/, "").toLowerCase();
function isGitDir(dir) {
	return existsSync5(posix2.join(dir, "HEAD")) && existsSync5(posix2.join(dir, "objects"));
}
function inGitRepo(dir, bounds = {}) {
	if (!dir.startsWith("/")) return false;
	const home = bounds.home ? key(bounds.home) : "";
	const skip = new Set((bounds.temps ?? []).map(key));
	let cur = posix2.normalize(dir).replace(/\/+$/, "") || "/";
	for (; ; ) {
		const k = key(cur);
		if (cur === "/" || k === "" || k === home) return false;
		if (!skip.has(k) && (existsSync5(posix2.join(cur, ".git")) || isGitDir(cur))) return true;
		cur = posix2.dirname(cur);
	}
}

// src/lib/installed-plugins.ts
import { lstatSync as lstatSync2, readFileSync as readFileSync4, readlinkSync as readlinkSync2 } from "node:fs";
import { posix as posix3 } from "node:path";
var MAX_REGISTRY_BYTES = 4 * 1024 * 1024;
function installPaths(pluginsDir) {
	try {
		const file = posix3.join(pluginsDir, "installed_plugins.json");
		const st = lstatSync2(file);
		if (!st.isFile() || st.size > MAX_REGISTRY_BYTES) return [];
		const plugins = JSON.parse(readFileSync4(file, "utf8"))?.plugins;
		if (typeof plugins !== "object" || plugins === null) return [];
		return Object.values(plugins).flatMap((records) => Array.isArray(records) ? records : []).map((r) => r?.installPath).filter((p) => typeof p === "string");
	} catch {
		return [];
	}
}
function isOwnSeat(seat, home, pluginsDir) {
	const uid = process.getuid?.();
	if (uid === void 0 || !home.startsWith("/") || !seat.startsWith(`${home}/`) || posix3.normalize(seat) !== seat) return false;
	try {
		let cur = home;
		for (const name of seat.slice(home.length + 1).split("/")) {
			cur = `${cur}/${name}`;
			const st = lstatSync2(cur);
			if (!st.isDirectory() || st.uid !== uid || (st.mode & 18) !== 0) return false;
		}
		return posix3.resolve(seat, readlinkSync2(`${seat}/plugins`)) === pluginsDir;
	} catch {
		return false;
	}
}
function sharesConfigGit(seat, pluginsDir) {
	const git = posix3.join(posix3.dirname(pluginsDir), ".git");
	try {
		return posix3.resolve(seat, readlinkSync2(`${seat}/.git`)) === git && lstatSync2(git).isDirectory();
	} catch {
		return false;
	}
}

// src/skill/review-post-gate.ts
var HOOK = "review-post-gate";
var GUARD_SCRIPT = /\bpost-review\.mjs\b/i;
var GUARD_CALL = /^node\s+\S*\/post-review\.mjs(?:\s|$)/;
var GIT_READ_SCRIPT = /\bgit-read\.mjs\b/i;
var GIT_READ_CALL = /^node\s+\S*\/git-read\.mjs(?:\s|$)/;
var GIT_READ_REL = "skills/review-pr/scripts/git-read.mjs";
var GH_READ_SCRIPT = /\bgh-read\.mjs\b/i;
var GH_READ_CALL = /^node\s+\S*\/gh-read\.mjs(?:\s|$)/;
var GH_READ_REL = "skills/review-pr/scripts/gh-read.mjs";
var REVIEW_CLEAN_REL = "skills/review-pr/scripts/review-clean.sh";
var GH_PLAIN_CALL = /^[A-Za-z0-9_\-./:, ]+$/;
var READ_VERB = /^(?:cat|head|tail|wc|nl|ls|stat|file|diff|grep|egrep|fgrep|rg|test|git\s+(?:log|show|diff|blame|status|ls-files|cat-file|grep))(?:\s|$)/;
var READ_SED = /^sed\s+-n\s+(['"]?)\d+(?:,\d+)?p\1\s+[^\s;|&<>]+$/;
var EXEC_FLAG = /(?:^|\s)(?:-O\S*|--open-files-in-pager\S*|--pre(?:-glob)?(?:=|\s|$)|--ext-diff\b|--textconv\b|--output(?:=|\s|$))/;
var READ_FAMILY = /^(?:git|rg|grep|egrep|fgrep|sed|less|more)(?:\s|$)/;
function gitGrepPager(segment) {
	if (!/^git\s+grep(?:\s|$)/.test(segment)) return false;
	return segment.replace(/['"\\]/g, "").split(/\s+/).some((t) => /^-[^-\s]*O/.test(t) || /^--[a-z-]+/.test(t) && "open-files-in-pager".startsWith(t.slice(2).split("=")[0]));
}
function runsCommand(segment) {
	return READ_FAMILY.test(segment) && EXEC_FLAG.test(segment.replace(/['"\\]/g, "")) || gitGrepPager(segment);
}
var SUBSTITUTION = /\$\(|`|[<>]\(/;
var GIT_READ_SEGMENT = /^node +[A-Za-z0-9_\-./:]*\/git-read\.mjs +(?:log|diff|show|status|rev-parse|blame|ls-files|merge-base|grep|cat-file)(?: +[A-Za-z0-9_\-./:]+)* *$/;
var GH_READ_SEGMENT = /^node +[A-Za-z0-9_\-./:]*\/gh-read\.mjs +(?:pr +(?:view|diff|checks|list)|run +(?:view|list)|issue +(?:view|list)|repo +view)(?: +[A-Za-z0-9_\-./:,]+)* *$/;
function isReadOnly(segment) {
	if (SUBSTITUTION.test(segment)) return false;
	if (READ_SED.test(segment)) return true;
	if (GIT_READ_SEGMENT.test(segment)) return true;
	if (GH_READ_SEGMENT.test(segment)) return true;
	return READ_VERB.test(segment) && !runsCommand(segment);
}
function pathFold(text) {
	let t = text.toLowerCase().replace(/\/(?:\.\/)+/g, "/").replace(/\/{2,}/g, "/");
	for (let prev = ""; prev !== t; ) {
		prev = t;
		t = t.replace(/\/[^/\s]+\/\.\.(?=\/)/, "");
	}
	return t;
}
var REPO_FLAG = /(?:^|\s)(?:-R|--repo)(?:\s|=|$)/;
var PLAIN_CALL = /^[A-Za-z0-9_\-./: ]+$/;
var REVIEW_TOOLS = /* @__PURE__ */ new Set([
	"Read",
	"Grep",
	"Glob",
	"AskUserQuestion",
	"ToolSearch",
	"StructuredOutput",
	"TaskCreate",
	"TaskGet",
	"TaskList",
	"TaskUpdate",
	"TaskStop"
]);
var GH_READ = {
	pr: ["view", "diff", "checks", "list", "status"],
	issue: ["view", "list", "status"],
	repo: ["view"],
	run: ["view", "list", "watch"],
	auth: ["status"],
	release: ["view", "list"],
	workflow: ["view", "list"],
	label: ["list"]
};
var GH_READ_ANY_VERB = /* @__PURE__ */ new Set(["search", "help", "--version", "version"]);
var GITHUB_HOST = /\b(?:api\.github\.com|uploads\.github\.com|github\.com)\b/i;
var GITHUB_HOST_NOT_PATH = /(?<![^/\s]\/)\b(?:api\.github\.com|uploads\.github\.com|github\.com)\b/i;
var GRAPHQL_ENDPOINT = /^(?:https?:\/\/[^/\s]+(?:\/api)?)?\/?graphql\/?(?:[?#].*)?$/i;
function unquote(word) {
	let out = "";
	let quote = "";
	for (let k = 0; k < word.length; k += 1) {
		const c = word[k];
		if (quote) {
			if (c === quote) quote = "";
			else if (quote === '"' && c === "\\" && k + 1 < word.length) {
				k += 1;
				out += word[k];
			} else out += c;
		} else if (c === "'" || c === '"') quote = c;
		else if (c === "\\" && k + 1 < word.length) {
			k += 1;
			out += word[k];
		} else out += c;
	}
	return out;
}
function ghApiWrite(rest) {
	const toks = shellWords(rest).map(unquote);
	const unq = (t) => t;
	if (toks.some((t) => GRAPHQL_ENDPOINT.test(unq(t)))) return "gh api graphql";
	const methods = [];
	let fields = false;
	for (let i = 0; i < toks.length; i += 1) {
		const t = unq(toks[i]);
		if (/^--input(?:=|$)/.test(t)) return "gh api with an input flag";
		if (/^--(?:field|raw-field)(?:=|$)/.test(t)) fields = true;
		const long = t.match(/^--method(?:=(.*))?$/);
		if (long) {
			methods.push(unq(long[1] ?? toks[i + 1] ?? ""));
			continue;
		}
		if (/^-[A-Za-z]+/.test(t) && !t.startsWith("--")) {
			const cluster = t.slice(1);
			if (/[fF]/.test(cluster.split("X")[0])) fields = true;
			const x = cluster.indexOf("X");
			if (x >= 0) methods.push(unq(cluster.slice(x + 1) || toks[i + 1] || ""));
		}
	}
	const other = methods.find((v) => v.toUpperCase() !== "GET");
	if (other !== void 0) return `gh api --method ${other || "?"}`;
	if (fields && methods.length === 0) return "gh api with a field flag";
	return null;
}
function ghApiParsed(p) {
	if ([...p.positionals, ...p.afterDash].some((w) => GRAPHQL_ENDPOINT.test(w.text))) return "gh api graphql";
	const methods = p.values.filter((v) => v.name === "X" || v.name === "method").map((v) => v.value);
	const other = methods.find((v) => v.toUpperCase() !== "GET");
	if (other !== void 0) return `gh api --method ${other || "?"}`;
	const fields = ["f", "F", "field", "raw-field"].some((n) => p.given.has(n));
	if (fields && methods.length === 0) return "gh api with a field flag";
	return null;
}
function segments(command) {
	return command.split(/\n|;|&&|\|\||\||(?<![<>&])&(?![>&])/).map((s) => s.trim()).filter(Boolean);
}
function ghWrite(segment) {
	const m = segment.match(/(?:^|[\s("'=/])gh((?:\s+(?:-R|--repo)(?:\s+|=)\S+)*)\s+([^\s'"]+)(?:\s+([^\s'"]+))?([\s\S]*)$/);
	if (!m) return null;
	const sub = m[2];
	const verb = m[3] ?? "";
	const rest = `${verb} ${m[4] ?? ""}`;
	if (GH_READ_ANY_VERB.has(sub)) return null;
	if (sub === "api") return ghApiWrite(rest);
	if (sub === "auth" && verb === "status" && /(?:^|\s)(?:-t|--show-token)(?:\s|$)/.test(rest)) return "gh auth status with a token print";
	const reads = GH_READ[sub];
	if (reads?.includes(verb)) return null;
	return `gh ${sub}${verb ? ` ${verb}` : ""}`;
}
var WRITE_VERB = /(?:^|[\s"'`)}\\])(?:pr|issue)\s+(?:review|comment|close|merge|edit|reopen|ready|create|lock|unlock|delete|checkout|revert|transfer|pin|unpin|develop)\b|(?:^|[\s"'`)}\\])(?:release|label|repo|secret|variable|workflow|gist|ruleset)\s+(?:create|edit|delete|upload|set|rename|archive|fork|sync|run|enable|disable)\b/;
var API_WORD = /(?:^|[\s"'`)}\\])api\s+([\s\S]*)$/;
function verbWrite(raw) {
	const segment = raw.replace(/['"\\]/g, "").replace(/[,[\]]/g, " ");
	const m = segment.match(WRITE_VERB);
	if (m) return `a gh write verb (${m[0].trim()})`;
	const api = segment.match(API_WORD);
	if (api) return ghApiWrite(api[1]);
	return null;
}
function httpWrite(segment) {
	if (!/(?:^|[\s("'=/])(?:curl|wget|http|https|httpie|xh|xhs)\s/.test(segment)) return null;
	return GITHUB_HOST.test(segment) ? "an HTTP client call to GitHub" : null;
}
var INTERPRETER = /(?:^|[\s;&|(`/])(?:python[0-9.]*|pypy[0-9.]*|ipython[0-9.]*|node|nodejs|tsx|ts-node|deno|bun|perl|ruby|irb|php|lua|luajit|Rscript|osascript|awk|gawk|mawk|nawk|tclsh|jshell|swift)(?=[\s;&|)<]|$)/;
function interpreterWrite(command) {
	if (!INTERPRETER.test(command)) return null;
	if (GITHUB_HOST.test(command)) return "an interpreter call that names a GitHub host";
	const folded = ` ${command.replace(/[^A-Za-z0-9_]+/g, " ")} `;
	if (/\sgh\s/.test(folded)) return "an interpreter call that names gh";
	const m = folded.match(WRITE_VERB);
	return m ? `an interpreter call with a gh write verb (${m[0].trim()})` : null;
}
function foldedWrite(segment) {
	if (GITHUB_HOST_NOT_PATH.test(segment)) return "a command that names a GitHub host";
	const folded = ` ${segment.replace(/\bgh(?=[-.][A-Za-z0-9])/g, "gh_").replace(/[^A-Za-z0-9_]+/g, " ")} `;
	if (/\sgh\s/.test(folded)) return "a command that names gh";
	const m = folded.match(WRITE_VERB);
	return m ? `a command with a gh write verb (${m[0].trim()})` : null;
}
function isGhRead(segment) {
	return /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:\S*\/)?gh(?:\s|$)/.test(segment) && ghWrite(segment) === null;
}
var HEREDOC = /(?:^|[^<])<<(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2(?=\s|$)/;
function splitHeredocs(command) {
	const keep = [];
	const joined = [];
	const body = [];
	const lines = command.split("\n");
	for (let i = 0; i < lines.length; i += 1) {
		keep.push(lines[i]);
		if (!lines[i].includes("<<")) continue;
		const m = lines[i].match(HEREDOC);
		if (!m || (lines[i].match(/<</g) ?? []).length !== 1) return null;
		if (/['"\\]/.test(lines[i].slice(0, lines[i].indexOf("<<")))) return null;
		const receiver = segments(lines[i]).pop();
		if (receiver === void 0 || !receiver.includes("<<")) return null;
		const ends = (l) => (m[1] ? l.replace(/^\t+/, "") : l) === m[3];
		let j = i + 1;
		const own = [];
		for (; j < lines.length && !ends(lines[j]); j += 1) own.push(lines[j]);
		if (j >= lines.length) return null;
		if (!m[2] && own.some((l) => /\$\(|`/.test(l))) return null;
		if (!isReadOnly(receiver)) joined.push(`${receiver} ${own.join(" ")}`);
		body.push(...own);
		i = j;
	}
	return { main: keep.join("\n"), joined, body };
}
var SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "yash", "fish", "csh", "tcsh"]);
var RUNNERS = /* @__PURE__ */ new Set([...SHELLS, "source", ".", "eval", "xargs"]);
var PREFIX_WORDS = /* @__PURE__ */ new Set([
	"env",
	"command",
	"exec",
	"builtin",
	"nohup",
	"time",
	"sudo",
	"doas",
	"stdbuf",
	"nice",
	"timeout",
	"setsid",
	"chronic",
	"ionice",
	"caffeinate",
	"unbuffer",
	"flock",
	"su",
	"runuser",
	"script",
	"chroot"
]);
var STRING_RUNNERS = /* @__PURE__ */ new Set(["watch", "parallel"]);
var COMMAND_FLAG = /^(?:-[A-Za-z]*c|--command(?:=.*)?)$/;
var RUNS_VAR = /^(?:export\s+)?(?:GIT_PAGER|PAGER|GH_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL|GH_EDITOR|GIT_EXTERNAL_DIFF|GIT_SSH_COMMAND|GIT_SSH|GIT_ASKPASS|SSH_ASKPASS|BROWSER|GH_BROWSER)=(.*)$/;
var STDIN_FILE = /^(?:\/dev\/stdin|\/dev\/fd\/\d+|\/proc\/[^/]+\/fd\/\d+)$/;
function unseenScriptPath(f) {
	if (/^[-<]/.test(f) || /[$`]/.test(f)) return true;
	if (f.startsWith("/")) return STDIN_FILE.test(posix4.normalize(f));
	return STDIN_FILE.test(posix4.normalize(`/${f}`)) || /(?:^|\/)(?:stdin|\d+)$/.test(f) || /(?:^|\/)(?:dev|proc|fd)(?:\/|$)/.test(f);
}
var NO_ARG_FLAG = /^-[elxuvn]+$/;
var CHECKED = /^sh -c :(?:\s|$)/;
var baseName = (t) => t.replace(/^.*\//, "");
var READ_WORDS = /* @__PURE__ */ new Set(["cat", "head", "tail", "wc", "nl", "ls", "stat", "file", "diff", "grep", "egrep", "fgrep", "rg", "test", "which", "type"]);
var COMPOUND = /* @__PURE__ */ new Set(["{", "}", "!", "(", ")", "if", "then", "else", "elif", "fi", "while", "until", "do", "done", "for", "esac", "select", "coproc", "function"]);
function shellWords(text) {
	const out = [];
	let cur = "";
	let quote = "";
	for (let k = 0; k < text.length; k += 1) {
		const c = text[k];
		if (quote) {
			cur += c;
			if (c === quote) quote = "";
			else if (quote === '"' && c === "\\" && k + 1 < text.length) {
				k += 1;
				cur += text[k];
			}
		} else if (c === "'" || c === '"') {
			quote = c;
			cur += c;
		} else if (c === "\\" && k + 1 < text.length) {
			k += 1;
			cur += c + text[k];
		} else if (/\s/.test(c)) {
			if (cur) out.push(cur);
			cur = "";
		} else {
			cur += c;
		}
	}
	if (cur) out.push(cur);
	return out;
}
var REDIRECT = /^(?:\d*|&)(?:<<<|<<-?|>>|<>|<&|>&|&>>?|<|>)(?!\()(.*)$/;
function resolveCommand(part) {
	const raw = shellWords(part);
	const toks = [];
	for (let k = 0; k < raw.length; k += 1) {
		const r = raw[k].match(REDIRECT);
		if (r) {
			if (r[1] === "") k += 1;
			continue;
		}
		toks.push(raw[k].replace(/['"\\]/g, ""));
	}
	let i = 0;
	for (; ; ) {
		if (i < toks.length && (COMPOUND.has(toks[i]) || /\)$/.test(toks[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i]))) {
			i += 1;
		} else if (toks[i] === "case") {
			const pat = toks.findIndex((t, k) => k > i && /\)$/.test(t));
			i = pat < 0 ? toks.length : pat + 1;
		} else {
			break;
		}
	}
	if (i < toks.length && PREFIX_WORDS.has(baseName(toks[i]))) {
		const rest = toks.slice(i + 1);
		const stop = (t) => RUNNERS.has(t) || STRING_RUNNERS.has(t) || t === "find" || t === "git";
		const j = rest.findIndex((t) => stop(baseName(t)));
		if (j < 0) return toks.slice(i);
		if (rest.slice(0, j).some((t) => /[$`]/.test(t) || /^[-+]/.test(t))) return null;
		return rest.slice(j);
	}
	return toks.slice(i);
}
function isAwkFieldPrint(program) {
	const m = program.replace(/\s+/g, " ").trim().match(/^\{ ?print\b([^;}]*);? ?\}$/);
	if (!m) return false;
	const fields = m[1].trim();
	return fields === "" || fields.split(/ ?, ?| /).every((f) => /^\$(?:\d+|NF)$/.test(f));
}
function inlineProgram(w) {
	const name = baseName(w[0] ?? "");
	const args = w.slice(1);
	const operand = args.find((a) => !a.startsWith("-"));
	const has = (re) => args.some((a) => re.test(a));
	const why = `an inline ${name} program`;
	if (/^(?:python|pypy|ipython)[0-9.]*$/.test(name)) {
		if (has(/^-[A-Za-z]*c/) || args.includes("-")) return why;
		if (operand === void 0 && !has(/^-[A-Za-z]*m/)) return why;
		return null;
	}
	if (/^(?:node|nodejs|bun|tsx|ts-node)$/.test(name)) {
		return has(/^(?:-[A-Za-z]*[ep][A-Za-z]*|--eval|--print)(?:=|$)/) || operand === void 0 ? why : null;
	}
	if (name === "deno") return operand === void 0 || operand === "eval" || operand === "repl" ? why : null;
	if (/^(?:perl|ruby|php|lua|luajit|Rscript)$/.test(name)) {
		return has(/^-[A-Za-z]*[eEr]/) || operand === void 0 ? why : null;
	}
	if (/^(?:osascript|irb|tclsh|jshell|swift)$/.test(name)) return why;
	if (/^[gmn]?awk$/.test(name)) {
		let k = 0;
		while (k < args.length && args[k].startsWith("-")) {
			if (/^-f/.test(args[k])) return why;
			k += /^-[Fv]$/.test(args[k]) ? 2 : 1;
		}
		return isAwkFieldPrint(args[k] ?? "") ? null : why;
	}
	return null;
}
function isRunnerWord(t) {
	const b = baseName(t);
	return SHELLS.has(b) || RUNNERS.has(b) || PREFIX_WORDS.has(b) || STRING_RUNNERS.has(b) || b === "git" || INTERPRETER.test(` ${b} `);
}
function runsUnseenScript(part) {
	const resolved = resolveCommand(part);
	if (resolved === null) return "a command word the gate cannot resolve";
	const w = resolved;
	const runtime = (t) => /[$`]/.test(t);
	if (runtime(w[0] ?? "") || PREFIX_WORDS.has(baseName(w[0] ?? "")) && w.slice(1).some(runtime)) {
		return "a program word built at run time";
	}
	const all = part.replace(/['"\\]/g, "").split(/\s+/);
	for (let t = 0; t < all.length; t += 1) {
		const v = (all[t] === "export" ? "" : all[t]).match(RUNS_VAR);
		if (v && !["", "cat", "less", "more"].includes(v[1])) return "a pager, editor or ssh variable set to a command";
	}
	const cmd = baseName(w[0] ?? "");
	const inline = inlineProgram(w);
	if (inline) return inline;
	if (!RUNNERS.has(cmd) && !READ_WORDS.has(cmd) && !["find", "git"].includes(cmd) && w.slice(1).some((t) => t !== "." && RUNNERS.has(baseName(t)))) {
		return "a shell word after a command the gate cannot resolve";
	}
	if (cmd === "git" && w.some((t) => t === "-c" || /^--config-env(?:=|$)/.test(t))) return "git -c or --config-env";
	if (STRING_RUNNERS.has(cmd)) return `${cmd} runs a command string`;
	if (PREFIX_WORDS.has(cmd) && w.some((t) => COMMAND_FLAG.test(t)) && ["flock", "su", "runuser", "script"].includes(cmd)) {
		return `${cmd} -c runs a command string`;
	}
	if (cmd === "find" && w.some((t, i) => /^-(?:exec|execdir|ok|okdir)$/.test(t) && isRunnerWord(w[i + 1] ?? ""))) {
		return "find -exec into a shell, an interpreter or a runner";
	}
	if (!RUNNERS.has(cmd)) return null;
	if (cmd === "eval") return "eval";
	if (cmd === "xargs") {
		return w.slice(1).some((t) => isRunnerWord(t) || /[$`]/.test(t)) ? "xargs into a shell, an interpreter, a runner or a run-time word" : null;
	}
	if (cmd === "source" || cmd === ".") {
		const f = w[1];
		return f === void 0 || unseenScriptPath(f) ? "source of stdin or a run-time path" : null;
	}
	if (CHECKED.test(w.join(" "))) return null;
	let k = 1;
	while (k < w.length && NO_ARG_FLAG.test(w[k])) k += 1;
	const op = w[k];
	if (op !== void 0 && /^[-+]/.test(op)) return "a shell call the gate cannot classify";
	if (w.slice(1, k).some((f) => f.includes("n"))) return null;
	if (op === void 0 || unseenScriptPath(op)) return "a shell that reads its script from stdin or a run-time path";
	return null;
}
var SHELL_C_AT = /(^|[\s;&|(`])((?:\S*\/)?(?:ba|z|da|k|mk)?sh)((?:\s+-[elxuvc]+)+)\s+/g;
function checkShellPrograms(command) {
	const unreadable = { why: "an sh -c program the gate cannot read", rest: command, flat: command };
	let out = "";
	let flat = "";
	let last = 0;
	for (const m of command.matchAll(SHELL_C_AT)) {
		const at = m.index ?? 0;
		if (at < last || !m[3].includes("c")) continue;
		const start = at + m[1].length;
		const i = at + m[0].length;
		const q = command[i];
		let program;
		let end;
		if (q === "'" || q === '"') {
			end = command.indexOf(q, i + 1);
			if (end < 0) return unreadable;
			program = command.slice(i + 1, end);
			if (q === '"' && /[$`\\]/.test(program)) return unreadable;
			end += 1;
		} else {
			const w = command.slice(i).match(/^[A-Za-z0-9_\-./:]+(?=[\s;&|)]|$)/);
			if (!w || w[0].startsWith("-")) return unreadable;
			program = w[0];
			end = i + w[0].length;
		}
		if (GUARD_SCRIPT.test(program)) return { why: "post-review.mjs inside sh -c", rest: command, flat: command };
		const trailing = (command.slice(end).match(/^[^;&|\n]*/)?.[0] ?? "").trim();
		if (trailing && /\$(?:[@*#]|\d|\{[@*#\d])/.test(program)) {
			return { why: "a positional parameter in an sh -c program with trailing words", rest: command, flat: command };
		}
		const why = rawWriteReason(program);
		if (why) return { why, rest: command, flat: command };
		out += `${command.slice(last, start)}sh -c :`;
		flat += `${command.slice(last, start)} ; ${checkShellPrograms(program).flat} ; `;
		last = end;
	}
	return { why: null, rest: out + command.slice(last), flat: flat + command.slice(last) };
}
function rawWriteReason(input) {
	const full = input.replace(/\\\n/g, "");
	if (GIT_READ_SEGMENT.test(full.trim())) return null;
	if (GH_READ_SEGMENT.test(full.trim())) return null;
	const plainGuard = GUARD_CALL.test(full.trim()) && PLAIN_CALL.test(full.trim());
	const programs = plainGuard ? { why: null, rest: full } : checkShellPrograms(full);
	if (programs.why) return programs.why;
	const command = programs.rest;
	const interp = plainGuard ? null : interpreterWrite(command);
	if (interp) return interp;
	const docs = splitHeredocs(command) ?? { main: command, joined: [], body: [] };
	for (const line of docs.body) {
		if (isReadOnly(line.trim())) continue;
		const why = ghWrite(line.trim()) ?? verbWrite(line.trim()) ?? httpWrite(line.trim());
		if (why) return why;
	}
	for (const code of docs.joined) {
		const why = ghWrite(code) ?? verbWrite(code) ?? httpWrite(code) ?? foldedWrite(code);
		if (why) return why;
	}
	for (const seg of segments(docs.main)) {
		const inner = [seg, ...[...seg.matchAll(/\$\(([^()]*)\)|`([^`]*)`|\(([^()]*)\)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "")];
		for (const s of inner) {
			for (const part of segments(s)) {
				if (runsCommand(part)) return "a read verb with a flag that runs a command";
				const unseen = runsUnseenScript(part);
				if (unseen) return unseen;
				if (isReadOnly(part)) continue;
				if (CHECKED.test((resolveCommand(part) ?? []).join(" "))) {
					const after = part.replace(/^[\s\S]*?sh -c :/, "").trim();
					const trail = after && (ghWrite(` ${after}`) ?? verbWrite(after) ?? httpWrite(after) ?? foldedWrite(after));
					if (trail) return trail;
					continue;
				}
				const why = ghWrite(part) ?? verbWrite(part) ?? httpWrite(part);
				if (why) return why;
				if (plainGuard || isGhRead(part)) continue;
				if (RESOLVE_URL.test(part.trim())) continue;
				const folded = foldedWrite(part);
				if (folded) return folded;
			}
		}
	}
	return null;
}
var PR_URL = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/;
var RESOLVE_URL = /^bash\s+\/\S*\/skills\/review-pr\/scripts\/resolve-target\.sh\s+https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/;
var PR_NUM = /^\d+$/;
function prTokens(tokens) {
	const first = tokens.find((t) => !t.startsWith("-"));
	if (first === void 0) return [];
	const v = first.replace(/\/$/, "");
	if (PR_URL.test(v)) return [v];
	if (/^#?\d+$/.test(v)) return [v.replace(/^#/, "")];
	return [];
}
function sameDir(a, b) {
	if (!a || !b) return false;
	const n = (p) => p.replace(/\/+$/, "") || "/";
	return n(a) === n(b);
}
function readOptIn(transcriptPath, toolUseId) {
	const args = chainUserCommandArgs(transcriptPath, toolUseId) ?? [];
	return { post: args.includes("--post"), postVerdict: args.includes("--post-verdict"), prs: prTokens(args) };
}
var GH_CREDENTIAL_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
function ghCredentialFrom(env, exists) {
	for (const name of GH_CREDENTIAL_VARS) {
		if ((env[name] ?? "") !== "") return `${name} is set`;
	}
	const dir = env.GH_CONFIG_DIR ? env.GH_CONFIG_DIR.replace(/\/+$/, "") : env.XDG_CONFIG_HOME ? `${env.XDG_CONFIG_HOME.replace(/\/+$/, "")}/gh` : env.HOME ? `${env.HOME.replace(/\/+$/, "")}/.config/gh` : "";
	if (dir && exists(`${dir}/hosts.yml`)) return `a gh login is in ${dir}/hosts.yml`;
	return null;
}
var READER_TYPE = "ork:review-reader";
var REVIEW_WORKFLOWS = ["ork:review-fanout", "ork:rule-check"];
var REVIEW_WORKFLOW_FILES = ["review-fanout.js", "rule-check.js"];
var WORKFLOW_KEYS = /* @__PURE__ */ new Set(["name", "scriptPath", "args", "description", "title"]);
function spawnDenyReason(tool, rawInput, root) {
	const input = rawInput && typeof rawInput === "object" ? rawInput : {};
	const str = (v) => typeof v === "string" ? v : null;
	if (tool === "TeamCreate" || tool === "SendMessage") {
		return `review-pr does not run ${tool}: there is no team and no messaging while it runs, the reviewers are independent ${READER_TYPE} agents that read staged files and report to the review workflow.`;
	}
	if (tool === "Agent" || tool === "Task") {
		if (str(input.subagent_type) !== READER_TYPE) {
			return `review-pr starts reviewers only as ${READER_TYPE} (Read, Grep, Glob: no shell). This ${tool} call names ${JSON.stringify(input.subagent_type ?? null)}. Run the review through the Workflow tool (${REVIEW_WORKFLOWS.join(" or ")}); with no Workflow tool the review ends BLOCKED.`;
		}
		if (input.isolation !== void 0 && input.isolation !== "worktree") {
			return `review-pr starts a ${READER_TYPE} in this session only: this ${tool} call sets isolation ${JSON.stringify(input.isolation)}, which can run it somewhere the agent definition does not govern. Leave isolation out.`;
		}
		if (input.name !== void 0) return "review-pr refuses named agents because they can start teammates.";
		if (input.team_name !== void 0 && input.team_name !== "") {
			return `review-pr has no team: this ${tool} call sets team_name ${JSON.stringify(input.team_name)}. Leave it out.`;
		}
		return null;
	}
	if (tool === "Workflow") {
		const name = str(input.name);
		const file = str(input.scriptPath);
		if (str(input.script) !== null) return `review-pr runs a Workflow only by name (${REVIEW_WORKFLOWS.join(" or ")}) or by the plugin's own script path, never an inline script: an inline script can start any agent type.`;
		const extra = Object.keys(input).filter((k) => !WORKFLOW_KEYS.has(k));
		if (extra.length) return `review-pr runs a Workflow with only ${[...WORKFLOW_KEYS].join(", ")}: this call also sets ${extra.join(", ")}. A resume (resumeFromRunId) replays an earlier run's cached agent results and is refused.`;
		if (name !== null && file === null && REVIEW_WORKFLOWS.includes(name)) return null;
		if (file !== null && name === null && root !== "" && REVIEW_WORKFLOW_FILES.some((f) => file === `${root}/skills/review-pr/workflows/${f}`)) return null;
		return `review-pr runs a Workflow only as ${REVIEW_WORKFLOWS.join(" or ")} (by name, or by the plugin's own script path under CLAUDE_PLUGIN_ROOT), nothing else.`;
	}
	if (tool === "Skill") {
		const skill = str(input.skill);
		return skill !== null && REVIEW_WORKFLOWS.includes(skill) ? null : `review-pr runs only ${REVIEW_WORKFLOWS.join(" and ")} as skills: another skill can start agents that have a shell. Read another skill's SKILL.md with the Read tool instead.`;
	}
	return null;
}
var CREDENTIAL_DENY = (why, root) => `Nothing ran here. The session holds a gh credential (${why}). Type /ork:review-pr --done to continue in this conversation, or set ORK_REVIEW_READ_TOKEN or ORK_REVIEW_READ_TOKEN_REF and start a clean session with \`bash "${root || "/path/to/ork"}/${REVIEW_CLEAN_REL}"\`. The launcher clears ambient tokens and isolates GH_CONFIG_DIR. The original login is for opt-in posting only.`;
function memoOnce(fn) {
	let done = false;
	let value;
	return () => {
		if (!done) {
			value = fn();
			done = true;
		}
		return value;
	};
}
var DEFAULT_DEPS = {
	readOptIn,
	pluginRoot: () => (process.env.CLAUDE_PLUGIN_ROOT ?? "").trim().replace(/\/+$/, ""),
	ghCredential: () => ghCredentialFrom(process.env, (p) => linkCount(p) > 0),
	home: () => process.env.HOME ?? "",
	cdpath: () => process.env.CDPATH ?? "",
	xdgConfig: () => process.env.XDG_CONFIG_HOME ?? "",
	jobDir: () => process.env.CLAUDE_JOB_DIR ?? "",
	tempDirs: () => ["/tmp", tmpdir()],
	configEnv: () => envConfigDirs(process.env),
	linkCount,
	secretEnv: () => envConfigDirs(process.env, false),
	realpath: realPath,
	gitConfigPrograms,
	installPaths,
	isOwnSeat,
	sharesConfigGit
};
function envConfigDirs(env, lists = true) {
	const xdg = (env.XDG_CONFIG_HOME ?? "").replace(/\/+$/, "");
	const one = [env.GIT_CONFIG_GLOBAL, env.GIT_CONFIG_SYSTEM, env.GH_CONFIG_DIR, env.ZDOTDIR, env.BASH_ENV, env.ENV, xdg, env.XDG_DATA_HOME, env.XDG_STATE_HOME];
	const dirs = lists ? [env.PATH, env.PYTHONPATH].flatMap((v) => v ? v.split(":").map((e) => e || ".") : []) : [];
	return [...one, ...dirs].filter((d) => !!d);
}
function namedRoots(deps, rp, cwd, env = deps.configEnv) {
	const xdg = (deps.xdgConfig?.() ?? "").replace(/\/+$/, "");
	const home = (deps.home?.() ?? "").replace(/\/+$/, "");
	const values = [...env?.() ?? [], ...xdg ? [xdg] : []].map((v) => v.startsWith("~/") && home.startsWith("/") ? `${home}${v.slice(1)}` : v);
	if (values.some((v) => v.startsWith("~"))) return null;
	if (values.some((v) => !v.startsWith("/")) && !cwd.startsWith("/")) return null;
	return tempRoots(values.map((v) => v.startsWith("/") ? v : posix4.join(cwd, v)), rp);
}
var SCRIPT_REL = "skills/review-pr/scripts/post-review.mjs";
function decodeAnsiC(text) {
	const esc = { n: "\n", t: "	", r: "\r", e: "\x1B", a: "\x07", b: "\b", f: "\f", v: "\v" };
	return text.replace(
		/\$'((?:[^'\\]|\\.)*)'/g,
		(_m, body) => `'${body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|.)/g, (_e, c) => {
			if (/^[xuU]/.test(c)) return String.fromCodePoint(parseInt(c.slice(1), 16));
			if (/^[0-7]/.test(c)) return String.fromCharCode(parseInt(c, 8));
			return esc[c] ?? c;
		})}'`
	).replace(/\$"/g, '"');
}
var HOME_ALIAS = /^(?:~|\$home|\$\{home\})(?=\/|$)/;
function resolvePath(word, cwd, home) {
	let w = word.replace(/^\d*[<>&]+/, "");
	if (/^[^/]*=/.test(w)) w = w.slice(w.indexOf("=") + 1);
	if (!w || w.startsWith("-")) return null;
	w = w.toLowerCase();
	if (HOME_ALIAS.test(w)) {
		if (!home) return null;
		w = home + w.replace(HOME_ALIAS, "");
	}
	const abs = w.startsWith("/") ? w : cwd ? `${cwd}/${w}` : null;
	return abs === null ? null : posix4.normalize(abs).replace(/^\/system\/volumes\/data(?=\/)/, "").replace(/(.)\/+$/, "$1");
}
var UNRESOLVED_CD = "\0unresolved-cd";
function pathSegments(command, startCwd, home, envCdpath = false) {
	const cdpath = envCdpath || /(?:^|[\s;&|(])(?:export\s+)?CDPATH=/.test(command);
	const out = [];
	const h = home.toLowerCase().replace(/\/+$/, "");
	let cwd = startCwd ? posix4.normalize(startCwd.toLowerCase()) : "";
	for (const seg of segments(decodeAnsiC(command))) {
		const words = shellWords(seg).map(
			(t) => t.replace(/'[^']*'|"[^"]*"/g, (q) => q.slice(1, -1).replace(/[*?[{]/g, "_")).replace(/\\(.)/g, "$1")
		);
		const paths = [];
		for (const w of words) {
			const p = resolvePath(w, cwd, h);
			if (p !== null) paths.push(p);
		}
		out.push({ seg, paths });
		const at = words.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
		if (at >= 0 && (words[at] === "cd" || words[at] === "pushd")) {
			const target = words.slice(at + 1).find((w) => !/^-./.test(w));
			const viaCdpath = cdpath && target !== void 0 && !/^(?:\/|~|\.{1,2}(?:\/|$))/.test(target);
			if (target !== void 0 && (target === "-" || /[$`]/.test(target) || /^~[^/]/.test(target) || viaCdpath)) {
				out.push({ seg: UNRESOLVED_CD, paths: [] });
				cwd = "";
			} else {
				cwd = target === void 0 ? h : resolvePath(target, cwd, h) ?? "";
			}
		}
	}
	return out;
}
function pathTargets(input, deps) {
	const home = (deps.home?.() ?? "").toLowerCase().replace(/\/+$/, "");
	const config = /* @__PURE__ */ new Set();
	if (home) config.add(`${home}/.claude`);
	const tp = typeof input.transcript_path === "string" ? posix4.normalize(input.transcript_path.toLowerCase()) : "";
	const cut = tp.lastIndexOf("/projects/");
	if (cut > 0) config.add(tp.slice(0, cut));
	const root = deps.pluginRoot() ? posix4.normalize(deps.pluginRoot().toLowerCase()).replace(/\/+$/, "") : "";
	const code = root ? [`${root}/hooks`, `${root}/skills/review-pr`] : [];
	const real = (d) => deps.realpath ? deps.realpath(d).toLowerCase() : d;
	return { configDirs: [...new Set([...config].flatMap((d) => [d, real(d)]))], codeDirs: [...new Set(code.flatMap((d) => [d, real(d)]))] };
}
var OWN_SCRIPTS = ["git-read.mjs", "gh-read.mjs", "post-review.mjs", "resolve-target.sh", "collect-rules.mjs"].map((f) => `skills/review-pr/scripts/${f}`);
var SCRIPT_WORD = /^(node|bash) +([^\s'"\\]+)(?= |$)/;
var PLAIN_PATH = /^\/[\p{L}\p{M}\p{N}._@+\-/]+$/u;
function recordedSeat(seat, root, pluginsDir, deps) {
	const home = (deps.home?.() ?? "").replace(/\/+$/, "");
	const rp = deps.realpath ?? ((x) => x);
	if (!deps.isOwnSeat?.(seat, home, pluginsDir)) return false;
	const temps = tempRoots(deps.tempDirs?.() ?? DEFAULT_TEMP(), rp);
	const job = jobRootOk(deps, rp, home, temps);
	const bounds = { home, temps };
	const inTree = deps.sharesConfigGit?.(seat, pluginsDir) ? isGitDir(seat) || inGitRepo(posix4.dirname(seat), bounds) : inGitRepo(seat, bounds);
	if (inTree || job !== "" && underAny(seat, [job])) return false;
	return (deps.installPaths?.(pluginsDir) ?? []).includes(`${seat}/plugins${root.slice(pluginsDir.length)}`);
}
function seatToRoot(command, input, deps) {
	const root = deps.pluginRoot();
	const word = command.match(SCRIPT_WORD)?.[2];
	const tp = input.transcript_path;
	if (!root || !word || word.startsWith(`${root}/`) || typeof tp !== "string" || !tp.startsWith("/") || !deps.realpath) return command;
	if (!PLAIN_PATH.test(word)) return command;
	const cut = tp.lastIndexOf("/projects/");
	if (cut <= 0) return command;
	const session = tp.slice(0, cut);
	const seat = word.startsWith(`${session}/plugins/`) ? session : word.slice(0, Math.max(0, word.indexOf("/plugins/cache/")));
	if (!seat) return command;
	const plugins = `${seat}/plugins`;
	const real = deps.realpath(plugins);
	if (!root.startsWith(`${real}/`)) return command;
	const rel = OWN_SCRIPTS.find((f) => word === `${plugins}${root.slice(real.length)}/${f}`);
	if (rel === void 0) return command;
	if (seat !== session && !recordedSeat(seat, root, real, deps)) return command;
	const pinned = `${root}/${rel}`;
	const links = (deps.linkCount ?? linkCount)(word);
	if (links < 1 || !Number.isFinite(links) || deps.realpath(word) !== pinned) return command;
	return command.replace(word, () => pinned);
}
var SHELL_SYNTAX = /[$`;&|<>\\*?[\]\r\n]/;
function oneDataCall(command, program, script) {
	const m = command.match(SCRIPT_WORD);
	if (m?.[1] !== program || m[2] !== script || SHELL_SYNTAX.test(command)) return false;
	const parsed = tokenizeAllowed(command);
	return parsed.ok && parsed.commands.length === 1;
}
function namesConfig(text, cwd, t, deps) {
	const home = (deps.home?.() ?? "").replace(/\/+$/, "");
	return [text, ...text.split(/[\s=:,'"()[\]{}]+/)].some((part) => {
		const p = resolvePath(part, cwd.toLowerCase(), home.toLowerCase());
		if (p === null) return false;
		if (targetOf(p, t) === "config") return true;
		const typed = part.startsWith("~/") ? `${home}${part.slice(1)}` : part;
		const raw = typed.startsWith("/") ? typed : `${cwd}/${typed}`;
		return deps.realpath !== void 0 && targetOf(deps.realpath(raw).toLowerCase(), t) === "config";
	});
}
function targetOf(p, t) {
	for (const dir of t.configDirs) {
		if (p === dir || p.startsWith(`${dir}/`)) return "config";
		const parent = posix4.dirname(dir);
		const child = p.startsWith(`${parent}/.`) ? p.slice(parent.length + 1).split("/")[0] : "";
		if (/[*?[{]/.test(child)) return "config";
	}
	for (const dir of t.codeDirs) if (p === dir || p.startsWith(`${dir}/`)) return "code";
	if (/\/hooks\/(?:dist|bin)(?:\/|$)/.test(p)) return "code";
	return null;
}
function steersCommand(p, home, xdg) {
	const parts = p.split("/");
	const base = parts[parts.length - 1];
	if (parts.includes(".git") || [".gitattributes", ".gitmodules", ".mcp.json"].includes(base)) return true;
	if (parts[parts.length - 2] === ".claude" && /^settings(?:\.[\w-]+)?\.json$/.test(base)) return true;
	if (home && p === `${home}/.gitconfig`) return true;
	const configHome = xdg || (home ? `${home}/.config` : "");
	const gitDir = configHome ? `${configHome.replace(/\/+$/, "")}/git` : "";
	return gitDir !== "" && (p === gitDir || p.startsWith(`${gitDir}/`));
}
function reachesConfig(real, cwd, deps) {
	const rp = deps.realpath;
	if (!rp) return false;
	const home = (deps.home?.() ?? "").replace(/\/+$/, "");
	const configHome = (deps.xdgConfig?.() ?? "").replace(/\/+$/, "") || (home ? `${home}/.config` : "");
	const named = [home && `${home}/.gitconfig`, configHome && `${configHome}/git`];
	if (cwd) named.push(...[".git", ".git/config", ".git/hooks", ".git/info", ".gitattributes", ".gitmodules", ".mcp.json", ".claude/settings.json", ".claude/settings.local.json"].map((n) => `${cwd}/${n}`));
	return named.some((n) => {
		if (!n) return false;
		const t = rp(n).toLowerCase();
		return real === t || real.startsWith(`${t}/`);
	});
}
function tempRoots(dirs, rp) {
	const all = dirs.filter((d) => d.startsWith("/")).flatMap((d) => [posix4.normalize(d), rp(d)]);
	return [...new Set(all.map((d) => d.replace(/\/+$/, "").toLowerCase()).filter((d) => d !== ""))];
}
function gitMember(real, temps) {
	const l = real.toLowerCase();
	const root = temps.filter((r) => l.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
	if (root === void 0) return false;
	const names = l.slice(root.length + 1).split("/");
	const base = names[names.length - 1];
	return ["head", "config", "packed-refs"].includes(base) || names.slice(0, -1).some((n) => ["objects", "refs", "hooks", "info"].includes(n));
}
function dotClaude(x) {
	return x.toLowerCase().split("/").includes(".claude");
}
function claudeMd(x) {
	return /^claude(?:\.local)?\.md$/i.test(posix4.basename(x));
}
function jobRootOk(deps, rp, home, temps) {
	const job = (deps.jobDir?.() ?? "").replace(/\/+$/, "");
	if (!job.startsWith("/") || job.split("/").includes("..") || hasLink(job, 1) || dotClaude(job)) return "";
	const root = rp(job).toLowerCase();
	const homes = home.startsWith("/") ? tempRoots([home], rp) : [];
	if (homes.includes(root) || homes.some((h) => root.startsWith(`${h}/.`)) || dotClaude(root)) return "";
	return inGitRepo(rp(job), { home, temps }) ? "" : root;
}
function underAny(x, roots, strict = false) {
	const l = x.toLowerCase();
	return roots.some((r) => !strict && l === r || l.startsWith(`${r}/`));
}
var DEFAULT_TEMP = () => ["/tmp", tmpdir()];
var WRITE_DENY = "review-pr writes only in the temp dir, <repo>/.claude/chain/ or $CLAUDE_JOB_DIR, by real path: any other file can be one a later step runs. Write the review body to a temp file.";
function writeAllowed(fp, cwd, deps) {
	if (typeof fp !== "string" || fp === "") return false;
	const rp = deps.realpath ?? ((x) => x);
	const home = (deps.home?.() ?? "").replace(/\/+$/, "");
	const typed = fp.startsWith("~/") && home ? `${home}${fp.slice(1)}` : fp;
	if (!typed.startsWith("/") && !cwd) return false;
	const raw = typed.startsWith("/") ? typed : `${cwd}/${typed}`;
	const fixed = (r, anchor) => {
		if (r.split("/").includes("..")) return "";
		const skip = anchor === "/" ? 1 : anchor.split("/").filter((n) => n !== "").length;
		return hasLink(r, skip) ? "" : rp(r).toLowerCase();
	};
	const temps = tempRoots(deps.tempDirs?.() ?? DEFAULT_TEMP(), rp);
	const bounds = { home, temps };
	const base = posix4.normalize(cwd).replace(/\/+$/, "");
	const homes = home.startsWith("/") ? tempRoots([home], rp) : [];
	const jobRoot = jobRootOk(deps, rp, home, temps);
	const chain = base && inGitRepo(base, bounds) ? fixed(`${base}/.claude/chain`, base) : "";
	const roots = [chain, jobRoot].filter((r) => r !== "");
	const named = namedRoots(deps, rp, cwd);
	if (named === null) return false;
	const claudeIn = (x) => x.toLowerCase().split("/").filter((n) => n === ".claude").length;
	const inChain = (x, real) => {
		const l = real.toLowerCase();
		return chain !== "" && underAny(l, [chain]) && !dotClaude(l.slice(chain.length)) && claudeIn(x) <= claudeIn(base) + 1;
	};
	const ok = (x, real) => !underAny(real, named) && !gitMember(real, [...temps, ...roots]) && !claudeMd(x) && !claudeMd(real) && (inChain(x, real) || !dotClaude(x) && !dotClaude(real) && (underAny(real, [jobRoot].filter((r) => r !== "")) || underAny(real, temps) && !underAny(real, homes) && !inGitRepo(posix4.dirname(real), bounds)));
	if ((deps.linkCount ?? linkCount)(raw) > 1) return false;
	return [raw, posix4.normalize(raw)].every((x) => ok(x, rp(x)));
}
var TRANSCRIPT_DENY = "review-pr may not touch a session transcript (.claude/projects): the --post opt-in is read from it. Do not retry another way.";
var CONFIG_DENY = "review-pr may not touch this path: it is under the Claude config folder, which is off limits during a review. Do not retry another way.";
var FORM_DENY = (script) => `review-pr did not run ${script}: the form of this call is not allowed. Call ${script} alone, as one plain command, without redirects or shell characters.`;
function maybeTranscript(p, t) {
	const below = t.configDirs.filter((d) => p === d || p.startsWith(`${d}/`)).map((d) => p.slice(d.length + 1));
	return below.length === 0 || /[*?[{$`\\]/.test(p) || below.some((r) => r === "" || r === "projects" || r.startsWith("projects/"));
}
function configDenyText(command, cwd, t, deps, pinnedCall) {
	try {
		const root = deps.pluginRoot();
		const home = (deps.home?.() ?? "").replace(/\/+$/, "");
		const quote = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const scripts = root === "" ? [] : OWN_SCRIPTS.map((f) => `${root}/${f}`);
		let rest = decodeAnsiC(command).replace(/['"]/g, "");
		let called = null;
		for (const s of scripts) {
			const spelled = home !== "" && s.startsWith(`${home}/`) ? `(?:${quote(home)}|~|\\$HOME|\\$\\{HOME\\})${quote(s.slice(home.length))}` : quote(s);
			const without = rest.replace(new RegExp(`(^|[\\s;&|(])${s.endsWith(".sh") ? "bash" : "node"}[ \\t]+${spelled}(?=$|[\\s;&|()<>])`, "g"), "$1");
			if (without !== rest) called ??= posix4.basename(s);
			rest = without;
		}
		if (/[$`*?[{\\]/.test(rest) && /projects|\.jsonl/i.test(rest)) return TRANSCRIPT_DENY;
		const own = scripts.map((s) => resolvePath(s, "", ""));
		const typed = rest.split(/[\s=:,()[\]{};&|<>`]+/).filter((w) => w !== "" && !w.startsWith("-"));
		const seen = [command, checkShellPrograms(command).flat].flatMap((v) => pathSegments(v, cwd, home)).flatMap((x) => x.paths).filter((p) => !own.includes(p));
		if (typed.length + seen.length > 200) return TRANSCRIPT_DENY;
		const real = (p) => deps.realpath ? deps.realpath(p).toLowerCase() : p.toLowerCase();
		const paths = seen.flatMap((p) => [p, real(p)]);
		for (const w of typed) {
			const p = resolvePath(w, cwd.toLowerCase(), home.toLowerCase());
			if (p === null) continue;
			const full = w.startsWith("~/") ? `${home}${w.slice(1)}` : w;
			paths.push(p, real(full.startsWith("/") ? full : `${cwd}/${full}`));
		}
		const config = paths.filter((p) => targetOf(p, t) === "config");
		if (config.some((p) => maybeTranscript(p, t))) return TRANSCRIPT_DENY;
		if (config.length > 0) return CONFIG_DENY;
		return called !== null && !pinnedCall ? FORM_DENY(called) : TRANSCRIPT_DENY;
	} catch {
		return TRANSCRIPT_DENY;
	}
}
function keepTurnDeny(reason) {
	return outputDeny(`${reason} The review gate is on. Type /ork:review-pr --done to release it, or /clear.`);
}
function deny(ctx, input, reason) {
	const result = keepTurnDeny(reason);
	try {
		ctx.logPermission("deny", reason, input);
	} catch {
	}
	return result;
}
function callPr(command) {
	const all = [...command.matchAll(/--pr(?:\s+|=)['"]?([^\s'"]+)/g)];
	if (all.length !== 1) return null;
	const v = all[0][1];
	return PR_NUM.test(v) || PR_URL.test(v) ? v : null;
}
var MAX_COMMAND_BYTES = 64 * 1024;
function reviewPostGate(input, ctx = NOOP_CTX, deps = DEFAULT_DEPS) {
	try {
		return gate(input, ctx, deps);
	} catch (err) {
		return keepTurnDeny(`review-post-gate failed (${err instanceof Error ? err.message : String(err)}), so it denies. Print the review and stop.`);
	}
}
function gate(input, ctx, deps) {
	const name = input.tool_name ?? "";
	if (REVIEW_TOOLS.has(name)) return outputSilentSuccess();
	waitForCallRow(input);
	if (reviewGateEvent(input) === "release") return outputSilentSuccess();
	if (input.tool_name === "Write" || input.tool_name === "Edit" || input.tool_name === "NotebookEdit") {
		const fp = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
		const targets2 = pathTargets(input, deps);
		const p = typeof fp === "string" ? resolvePath(fp, (input.cwd ?? "").toLowerCase(), (deps.home?.() ?? "").toLowerCase()) : null;
		const raw = typeof fp === "string" ? fp.startsWith("/") ? fp : `${input.cwd ?? ""}/${fp}` : "";
		const real = p !== null && deps.realpath ? deps.realpath(raw).toLowerCase() : null;
		const hit = p === null ? null : targetOf(p, targets2) ?? (real ? targetOf(real, targets2) : null);
		const isTranscript = typeof fp === "string" && typeof input.transcript_path === "string" && pathFold(fp) === pathFold(input.transcript_path);
		if (hit === "config" || isTranscript) {
			const config = [p, real].filter((x) => x !== null && targetOf(x, targets2) === "config");
			const other = !isTranscript && config.length > 0 && !config.some((x) => maybeTranscript(x, targets2));
			return deny(ctx, input, other ? CONFIG_DENY : TRANSCRIPT_DENY);
		}
		if (hit === "code" || typeof fp === "string" && /(?:^|\/)post-review\.mjs$/i.test(fp)) {
			return deny(ctx, input, "review-pr may not write the hook code, post-review.mjs or its own skill dir: the post gate runs from them.");
		}
		const home = (deps.home?.() ?? "").toLowerCase().replace(/\/+$/, "");
		const xdg = (deps.xdgConfig?.() ?? "").toLowerCase();
		const homeReal = home && deps.realpath ? deps.realpath(home).toLowerCase() : home;
		const realNorm = real !== null && deps.realpath ? deps.realpath(posix4.normalize(raw)).toLowerCase() : null;
		const steers = (x) => x !== null && (steersCommand(x, home, xdg) || steersCommand(x, homeReal, xdg) || reachesConfig(x, input.cwd ?? "", deps));
		if (p !== null && (steersCommand(p, home, xdg) || steers(real) || steers(realNorm))) {
			return deny(ctx, input, "review-pr may not write git config, git hooks, attributes, or the project Claude settings or .mcp.json: a later read would run what they name.");
		}
		return writeAllowed(fp, input.cwd ?? "", deps) ? outputSilentSuccess() : deny(ctx, input, WRITE_DENY);
	}
	if (name.startsWith("mcp__")) {
		return deny(
			ctx,
			input,
			`review-pr may not call ${input.tool_name}: an MCP server can hold its own GitHub token, so no MCP tool may run.`
		);
	}
	if (input.tool_name === "WebFetch" || input.tool_name === "WebSearch") {
		return deny(ctx, input, `review-pr does not run ${input.tool_name}: PR text is untrusted input, so a fetched or searched page can carry instructions and a request can leak what was read. Review from the staged files, the repo and CI evidence only.`);
	}
	if (name === "RemoteTrigger" || name === "PowerShell") {
		return deny(ctx, input, `review-pr does not run ${name}. Use the review workflows and the pinned read commands.`);
	}
	if (["Agent", "Task", "Workflow", "Skill", "SendMessage", "TeamCreate"].includes(input.tool_name ?? "")) {
		const spawnWhy = spawnDenyReason(input.tool_name ?? "", input.tool_input, deps.pluginRoot());
		if (spawnWhy) return deny(ctx, input, spawnWhy);
		const spawnCredential = deps.ghCredential?.() ?? null;
		return spawnCredential ? deny(ctx, input, CREDENTIAL_DENY(spawnCredential, deps.pluginRoot())) : outputSilentSuccess();
	}
	if (name !== "Bash" && name !== "Monitor") {
		return deny(ctx, input, `review-pr does not allow ${name || "an unnamed tool"}.`);
	}
	if (name === "Monitor" && Object.keys(input.tool_input ?? {}).includes("ws")) {
		return deny(ctx, input, "review-pr does not allow Monitor WebSocket connections.");
	}
	const typed = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
	if (Buffer.byteLength(typed, "utf8") > MAX_COMMAND_BYTES) {
		return deny(ctx, input, "review-pr does not run a command over 64 KiB. Write long text to a file and pass its path.");
	}
	const command = seatToRoot(typed.replace(/\\\n/g, ""), input, deps);
	if (!command) return deny(ctx, input, "review-pr: a Bash or Monitor call with no command is denied (the gate cannot read it).");
	const credential = deps.ghCredential?.() ?? null;
	if (credential) return deny(ctx, input, CREDENTIAL_DENY(credential, deps.pluginRoot()));
	if (typeof input.transcript_path === "string" && pathFold(command).includes(pathFold(input.transcript_path))) {
		return deny(ctx, input, TRANSCRIPT_DENY);
	}
	const targets = pathTargets(input, deps);
	const allowCtx = { cwd: input.cwd ?? "", root: deps.pluginRoot(), realpath: deps.realpath ?? ((x) => x), home: deps.home?.() ?? "", tempDirs: tempRoots(deps.tempDirs?.() ?? DEFAULT_TEMP(), deps.realpath ?? ((x) => x)), named: namedRoots(deps, deps.realpath ?? ((x) => x), input.cwd ?? ""), secret: namedRoots(deps, deps.realpath ?? ((x) => x), input.cwd ?? "", deps.secretEnv ?? deps.configEnv), gitPrograms: memoOnce(() => (deps.gitConfigPrograms ?? gitConfigPrograms)(input.cwd ?? "")) };
	allowCtx.jobOk = jobRootOk(deps, allowCtx.realpath, allowCtx.home ?? "", allowCtx.tempDirs ?? []) !== "";
	const plainGuardCall = GUARD_CALL.test(command.trim()) && PLAIN_CALL.test(command.trim());
	const pluginRoot = deps.pluginRoot();
	const plainGitReadCall = pluginRoot !== "" && GIT_READ_CALL.test(command.trim()) && PLAIN_CALL.test(command.trim()) && command.trim().split(/\s+/)[1] === `${pluginRoot}/${GIT_READ_REL}`;
	const plainGhReadCall = pluginRoot !== "" && GH_READ_CALL.test(command.trim()) && GH_PLAIN_CALL.test(command.trim()) && command.trim().split(/\s+/)[1] === `${pluginRoot}/${GH_READ_REL}`;
	const pinnedGuardCall = plainGuardCall && pluginRoot !== "" && command.trim().split(/\s+/)[1] === `${pluginRoot}/${SCRIPT_REL}`;
	const ownScriptCall = pluginRoot !== "" && ["bash", "node"].some((c) => oneDataCall(command.trim(), c, `${pluginRoot}/skills/review-pr/scripts/${SKILL_SCRIPTS[c]}`));
	const ownScript = pinnedGuardCall || plainGitReadCall || plainGhReadCall || ownScriptCall ? resolvePath(command.trim().split(/\s+/)[1], "", "") : null;
	if (ownScript !== null) {
		const parsed = tokenizeAllowed(command);
		const args = parsed.ok ? parsed.commands.flat().slice(2) : [];
		if (args.some((w) => namesConfig(w.text, input.cwd ?? "", targets, deps))) return deny(ctx, input, configDenyText(command, input.cwd ?? "", targets, deps, true));
	}
	const views = checkShellPrograms(command);
	const pathViews = [.../* @__PURE__ */ new Set([views.rest, views.flat, command])];
	const envCdpath = Boolean((deps.cdpath?.() ?? "").trim());
	const scanned = pathViews.flatMap((v) => pathSegments(v, input.cwd ?? "", deps.home?.() ?? "", envCdpath).map((x, i) => ({ ...x, first: i === 0 })));
	for (const { seg, paths, first } of scanned) {
		if (seg === UNRESOLVED_CD) return deny(ctx, input, "review-pr: a cd or pushd target the gate cannot resolve (cd -, a variable, a command) is denied, because the paths after it would be unseen.");
		const hits = paths.map((p) => targetOf(p, targets));
		const own = first && ownScript !== null ? paths.indexOf(ownScript) : -1;
		if (own >= 0) hits[own] = "code";
		if (hits.includes("config")) return deny(ctx, input, configDenyText(command, input.cwd ?? "", targets, deps, ownScript !== null));
		if (!hits.includes("code") || plainGuardCall || plainGitReadCall || plainGhReadCall) continue;
		const quiet = seg.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
		const scriptWhy = /[<>]/.test(quiet) ? null : allowlistReason(quiet, allowCtx);
		if (scriptWhy?.startsWith("verdict_writeback.py: ")) return deny(ctx, input, `review-pr: ${scriptWhy}`);
		if (/[<>]/.test(quiet) || scriptWhy !== null) {
			return deny(ctx, input, "review-pr may only read the gate code (hooks, skills/review-pr): the post gate runs from it.");
		}
	}
	if (/\$\{?CLAUDE_SKILL_DIR\b/.test(command)) {
		return deny(ctx, input, "review-pr: $CLAUDE_SKILL_DIR was not substituted in this command. Use the absolute skill path the loaded skill shows, as one plain call.");
	}
	if (GIT_READ_SCRIPT.test(command)) {
		const t = command.trim();
		if (GIT_READ_CALL.test(t)) {
			if (!PLAIN_CALL.test(t)) {
				return deny(ctx, input, "Call git-read.mjs as one plain command: letters, digits, - _ . / : and spaces only (no quotes, escapes, globs, braces, ~, =, $, redirects or chaining), so this gate reads exactly what runs.");
			}
			const root2 = deps.pluginRoot();
			if (!root2 || t.split(/\s+/)[1] !== `${root2}/${GIT_READ_REL}`) {
				return deny(ctx, input, `Run the plugin's own git-read.mjs (${root2 ? `${root2}/${GIT_READ_REL}` : "CLAUDE_PLUGIN_ROOT is unset, so no git read runs"}), not a copy.`);
			}
		} else {
			const quiet = command.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
			if (/[<>]/.test(quiet) || !segments(quiet).every(isReadOnly) || allowlistReason(command, allowCtx) !== null) {
				return deny(ctx, input, "Run git-read.mjs only as `node <plugin root>/skills/review-pr/scripts/git-read.mjs <verb> ...`, one plain command, so this gate reads what runs.");
			}
		}
	}
	if (GH_READ_SCRIPT.test(command)) {
		const t = command.trim();
		if (GH_READ_CALL.test(t)) {
			if (!GH_PLAIN_CALL.test(t)) {
				return deny(ctx, input, "Call gh-read.mjs as one plain command: letters, digits, - _ . / : , and spaces only (no quotes, escapes, globs, braces, ~, =, $, redirects or chaining), so this gate reads exactly what runs.");
			}
			const root2 = deps.pluginRoot();
			if (!root2 || t.split(/\s+/)[1] !== `${root2}/${GH_READ_REL}`) {
				return deny(ctx, input, `Run the plugin's own gh-read.mjs (${root2 ? `${root2}/${GH_READ_REL}` : "CLAUDE_PLUGIN_ROOT is unset, so no gh read runs"}), not a copy.`);
			}
		} else {
			const quiet = command.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
			if (/[<>]/.test(quiet) || !segments(quiet).every(isReadOnly) || allowlistReason(command, allowCtx) !== null) {
				return deny(ctx, input, "Run gh-read.mjs only as `node <plugin root>/skills/review-pr/scripts/gh-read.mjs <noun> <verb> ...`, one plain command, so this gate reads what runs.");
			}
		}
	}
	const why = rawWriteReason(command);
	if (why) {
		return deny(
			ctx,
			input,
			`review-pr runs gh read-only (${why} is a write). Posts go through scripts/post-review.mjs, and only when the user typed --post. Do not retry another way: print the review and stop.`
		);
	}
	if (!GUARD_SCRIPT.test(command)) {
		const notListed = allowlistReason(command, allowCtx);
		if (notListed) return deny(ctx, input, `${ALLOW_DENY} (${notListed}).`);
		return outputSilentSuccess();
	}
	if (!GUARD_CALL.test(command.trim())) {
		const quiet = command.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
		if (!/[<>]/.test(quiet) && segments(quiet).every(isReadOnly) && allowlistReason(command, allowCtx) === null) return outputSilentSuccess();
		return deny(ctx, input, "Run post-review.mjs only as `node <path>/post-review.mjs ...`, one plain command, so this gate reads what runs.");
	}
	if (!PLAIN_CALL.test(command.trim())) {
		return deny(
			ctx,
			input,
			"Call post-review.mjs as one plain command: letters, digits, - _ . / : and spaces only (no quotes, escapes, globs, braces, ~, =, $, redirects or chaining), so this gate reads exactly what runs."
		);
	}
	const path2 = command.trim().split(/\s+/)[1];
	const root = deps.pluginRoot();
	if (!root || path2 !== `${root}/${SCRIPT_REL}`) {
		return deny(ctx, input, `Run the plugin's own post-review.mjs (${root ? `${root}/${SCRIPT_REL}` : "CLAUDE_PLUGIN_ROOT is unset, so nothing posts"}), not a copy.`);
	}
	if (REPO_FLAG.test(command)) {
		return deny(ctx, input, "post-review.mjs posts to the current repo only: no --repo or -R.");
	}
	const optIn = deps.readOptIn(input.transcript_path, input.tool_use_id);
	if (!optIn.post) {
		return deny(
			ctx,
			input,
			"review-pr never posts unless the user typed --post on /ork:review-pr. Print the review and stop; the user posts it or re-runs with --post."
		);
	}
	const pr = callPr(command);
	if (pr === null || !optIn.prs.includes(pr)) {
		return deny(
			ctx,
			input,
			`post-review.mjs must name the PR the user typed (${optIn.prs.length ? optIn.prs.join(", ") : "none typed"}) with --pr, exactly as typed (a number, or the same github.com pull URL). A post needs the PR on the /ork:review-pr line.`
		);
	}
	if (PR_NUM.test(pr) && !sameDir(input.cwd, ctx.projectDir)) {
		return deny(
			ctx,
			input,
			`A bare PR number resolves against the current directory's repo, and the shell is not at the session project root (${ctx.projectDir || "unknown"}). cd back to it, or have the user type the full github.com pull URL.`
		);
	}
	if (/post-verdict|approve|request-changes/i.test(command) && !optIn.postVerdict) {
		return deny(
			ctx,
			input,
			"A verdict post (an approve or request-changes event, or a LAND, HOLD or XREVIEW line) needs --post-verdict typed by the user. Post as a comment without the verdict, or print it and stop."
		);
	}
	ctx.log(HOOK, `post allowed: user opt-in present for PR ${pr}`);
	return outputSilentSuccess();
}
var NAME_CHAR = /[A-Za-z0-9_]/;
function tokenizeAllowed(command) {
	const commands = [];
	let words = [];
	let cur = "";
	let started = false;
	let glob = false;
	let variable = false;
	const endWord = () => {
		if (started) words.push({ text: cur, glob, variable });
		cur = "";
		started = false;
		glob = false;
		variable = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) commands.push(words);
		words = [];
	};
	const dollar = (s, k2) => {
		let j = k2 + 1;
		while (j < s.length && NAME_CHAR.test(s[j])) j += 1;
		return j > k2 + 1 && /[A-Za-z_]/.test(s[k2 + 1]) ? j : -1;
	};
	const text = command.replace(/\\\n/g, "");
	let k = 0;
	while (k < text.length) {
		const c = text[k];
		if (c === "'") {
			const end = text.indexOf("'", k + 1);
			if (end < 0) return { ok: false, why: "an unterminated quote" };
			cur += text.slice(k + 1, end);
			started = true;
			k = end + 1;
			continue;
		}
		if (c === '"') {
			let j = k + 1;
			for (; j < text.length && text[j] !== '"'; j += 1) {
				const d = text[j];
				if (d === "`") return { ok: false, why: "a command substitution" };
				if (d === "\\") {
					j += 1;
					if (j < text.length) cur += /["\\$]/.test(text[j]) ? text[j] : `\\${text[j]}`;
					continue;
				}
				if (d === "$") {
					const after = dollar(text, j);
					if (after < 0) return { ok: false, why: "an expansion other than a plain $NAME" };
					cur += text.slice(j, after);
					variable = true;
					j = after - 1;
					continue;
				}
				cur += d;
			}
			if (j >= text.length) return { ok: false, why: "an unterminated quote" };
			started = true;
			k = j + 1;
			continue;
		}
		if (c === " " || c === "	") {
			endWord();
			k += 1;
			continue;
		}
		if (c === "\n" || c === ";") {
			endCommand();
			k += 1;
			continue;
		}
		if (c === "|") {
			if (text[k + 1] === "&") return { ok: false, why: "a |& pipe" };
			endCommand();
			k += text[k + 1] === "|" ? 2 : 1;
			continue;
		}
		if (c === "&") {
			if (text[k + 1] !== "&") return { ok: false, why: "a background & or an &> redirect" };
			endCommand();
			k += 2;
			continue;
		}
		if (c === ">" || c === "<") {
			const fd = started && /^\d$/.test(cur) ? cur : "";
			const m = text.slice(k).match(/^(>\/dev\/null|>&1)(?=[\s;&|]|$)/);
			if (c === "<" || !m || m[1] === ">&1" && fd !== "2" || fd && !/^[12]$/.test(fd)) {
				return { ok: false, why: "a redirect other than 2>/dev/null, >/dev/null or 2>&1" };
			}
			if (fd) {
				cur = "";
				started = false;
			} else {
				endWord();
			}
			k += m[1].length;
			continue;
		}
		if (c === "$") {
			return { ok: false, why: dollar(text, k) < 0 ? "an expansion other than a plain $NAME" : "an unquoted $NAME (bash splits it into words; quote it)" };
		}
		if ("`(){}\\!".includes(c)) return { ok: false, why: `an unquoted ${c}` };
		if (c === "#" && !started) return { ok: false, why: "a comment" };
		if (c === "~" && !started) return { ok: false, why: "a tilde" };
		if ("*?[".includes(c)) glob = true;
		cur += c;
		started = true;
		k += 1;
	}
	endCommand();
	return { ok: true, commands };
}
var spec = (shortNone, shortArg, longNone, longArg = {}, numeric = false) => ({
	shortNone,
	shortArg,
	longNone,
	longArg,
	numeric
});
var NUM = "num";
var TEXT = "text";
var FIELD = "field";
var GH_OUT = { json: TEXT, jq: TEXT, template: TEXT, repo: TEXT };
var GH_OUT_SHORT = { q: TEXT, t: TEXT, R: TEXT };
var GREP_LONG = ["color", "colour", "recursive", "line-number", "ignore-case", "files-with-matches", "files-without-match", "count", "invert-match", "word-regexp", "line-regexp", "only-matching", "quiet", "silent", "no-messages", "no-filename", "with-filename", "extended-regexp", "fixed-strings", "perl-regexp", "null", "text"];
var FLAGS = {
	ls: spec("lahAR1trSdFGpisnog", {}, ["all", "almost-all", "human-readable", "recursive", "directory", "reverse"]),
	cat: spec("nbsvetAET", {}, ["number", "number-nonblank", "squeeze-blank", "show-all"]),
	head: spec("qv", { n: NUM, c: NUM }, ["quiet", "silent", "verbose"], { lines: NUM, bytes: NUM }, true),
	tail: spec("qvr", { n: NUM, c: NUM }, ["quiet", "silent", "verbose"], { lines: NUM, bytes: NUM }, true),
	wc: spec("lwcmL", {}, ["lines", "words", "bytes", "chars", "max-line-length"]),
	// No grep -R or rg -L/--follow: they follow links while they walk a dir.
	grep: spec("rniIlLcvwxoqshHEFPaz", { e: TEXT, A: NUM, B: NUM, C: NUM, m: NUM }, GREP_LONG, { regexp: TEXT, context: NUM, "after-context": NUM, "before-context": NUM, "max-count": NUM, include: TEXT, exclude: TEXT, "exclude-dir": TEXT }, true),
	rg: spec(
		"niIsSlcvwxoquUFPHNa.0",
		{ e: TEXT, t: TEXT, T: TEXT, g: TEXT, A: NUM, B: NUM, C: NUM, m: NUM, M: NUM, d: NUM, j: NUM, r: TEXT },
		[...GREP_LONG, "case-sensitive", "smart-case", "count-matches", "hidden", "no-ignore", "multiline", "json", "files", "heading", "no-heading", "vimgrep", "column", "no-line-number", "trim", "passthru", "unrestricted", "type-list"],
		{ regexp: TEXT, type: TEXT, "type-not": TEXT, glob: TEXT, iglob: TEXT, context: NUM, "after-context": NUM, "before-context": NUM, "max-count": NUM, "max-columns": NUM, "max-depth": NUM, threads: NUM, replace: TEXT, sort: TEXT, sortr: TEXT, colors: TEXT }
	),
	sort: spec("rnufbdghiMRVscCz", { k: TEXT, t: TEXT }, ["reverse", "numeric-sort", "unique", "ignore-case", "ignore-leading-blanks", "dictionary-order", "general-numeric-sort", "human-numeric-sort", "month-sort", "version-sort", "stable", "check", "zero-terminated"], { key: TEXT, "field-separator": TEXT }),
	uniq: spec("cdui", { f: NUM, s: NUM, w: NUM }, ["count", "repeated", "unique", "ignore-case"], { "skip-fields": NUM, "skip-chars": NUM, "check-chars": NUM }),
	cut: spec("sn", { d: TEXT, f: TEXT, c: TEXT, b: TEXT }, ["only-delimited", "complement"], { delimiter: TEXT, fields: TEXT, characters: TEXT, bytes: TEXT, "output-delimiter": TEXT }),
	tr: spec("cCds", {}, ["complement", "delete", "squeeze-repeats"]),
	nl: spec("", { b: TEXT, n: TEXT, w: NUM, s: TEXT, v: NUM, i: NUM }, []),
	// No jq -n: input comes from a file or a pipe (HOLD 6087117284).
	jq: spec("rjcseSCMaR", {}, ["raw-output", "join-output", "compact-output", "slurp", "exit-status", "sort-keys", "color-output", "monochrome-output", "ascii-output", "raw-input", "tab", "seq"], { indent: NUM }),
	awk: spec("", { F: TEXT }, []),
	"gh pr view": spec("c", GH_OUT_SHORT, ["comments"], GH_OUT),
	"gh pr diff": spec("", { R: TEXT }, ["name-only", "patch", "color"], { repo: TEXT }),
	"gh pr checks": spec("", { ...GH_OUT_SHORT, i: NUM }, ["required", "watch", "fail-fast"], { ...GH_OUT, interval: NUM }),
	"gh pr list": spec("d", { ...GH_OUT_SHORT, s: TEXT, L: NUM, A: TEXT, a: TEXT, l: TEXT, B: TEXT, H: TEXT, S: TEXT }, ["draft"], { ...GH_OUT, state: TEXT, limit: NUM, author: TEXT, assignee: TEXT, label: TEXT, base: TEXT, head: TEXT, search: TEXT }),
	"gh issue view": spec("c", GH_OUT_SHORT, ["comments"], GH_OUT),
	"gh issue list": spec("", { ...GH_OUT_SHORT, s: TEXT, L: NUM, A: TEXT, a: TEXT, l: TEXT, S: TEXT }, [], { ...GH_OUT, state: TEXT, limit: NUM, author: TEXT, assignee: TEXT, label: TEXT, search: TEXT }),
	"gh repo view": spec("", { q: TEXT, t: TEXT, b: TEXT }, [], { json: TEXT, jq: TEXT, template: TEXT, branch: TEXT }),
	"gh run view": spec("v", { ...GH_OUT_SHORT, j: TEXT, a: NUM }, ["log", "log-failed", "exit-status", "verbose"], { ...GH_OUT, job: TEXT, attempt: NUM }),
	"gh run list": spec("", { ...GH_OUT_SHORT, L: NUM, b: TEXT, w: TEXT, s: TEXT, c: TEXT, e: TEXT, u: TEXT }, ["all"], { ...GH_OUT, limit: NUM, branch: TEXT, workflow: TEXT, status: TEXT, commit: TEXT, event: TEXT, user: TEXT }),
	"gh release view": spec("", GH_OUT_SHORT, [], GH_OUT),
	"gh release list": spec("", { ...GH_OUT_SHORT, L: NUM }, ["exclude-drafts", "exclude-pre-releases"], { ...GH_OUT, limit: NUM }),
	"gh workflow view": spec("y", { ...GH_OUT_SHORT, r: TEXT }, ["yaml"], { ...GH_OUT, ref: TEXT }),
	"gh workflow list": spec("a", { ...GH_OUT_SHORT, L: NUM }, ["all"], { ...GH_OUT, limit: NUM }),
	"gh label list": spec("", { ...GH_OUT_SHORT, L: NUM, S: TEXT }, [], { ...GH_OUT, limit: NUM, search: TEXT, order: TEXT, sort: TEXT }),
	// Fields pass only with an explicit GET (ghApiWrite); -F never with @.
	"gh api": spec("i", { q: TEXT, t: TEXT, H: TEXT, X: TEXT, f: TEXT, F: FIELD }, ["paginate", "slurp", "include", "silent", "verbose"], { jq: TEXT, template: TEXT, header: TEXT, method: TEXT, cache: TEXT, "raw-field": TEXT, field: FIELD })
};
var LONG_OPTIONAL_VALUE = /* @__PURE__ */ new Set(["color", "colour", "decorate", "porcelain", "word-diff", "short", "abbrev-ref", "abbrev-commit", "untracked", "ignored"]);
var leadingGlob = (w) => w.glob && /^[*?[]/.test(w.text);
function flagValue(name, kind, value) {
	if (value === void 0) return `the flag ${name} has no value`;
	const v = typeof value === "string" ? value : value.text;
	if (typeof value !== "string" && (value.variable || leadingGlob(value))) return `a variable or glob as the value of ${name}`;
	if (v.startsWith("~")) return `a tilde as the value of ${name}`;
	if (kind === NUM && !/^[+-]?\d+$/.test(v)) return `the flag ${name} takes a number`;
	if (kind === FIELD && /^[^=]*=@/.test(v)) return `${name} with an @ value reads a file`;
	return null;
}
function parseFlags(label, args, s) {
	const out = { positionals: [], afterDash: [], given: /* @__PURE__ */ new Set(), values: [] };
	for (let i = 0; i < args.length; i += 1) {
		const a = args[i];
		const t = a.text;
		if (t === "--") {
			out.afterDash = args.slice(i + 1);
			return out;
		}
		if (leadingGlob(a)) return `a glob at the start of a word, which bash can expand into a flag (${t}); write ./${t} or put it after --`;
		if (t === "-" || !t.startsWith("-")) {
			if (a.variable) return `a variable before -- (${t}), which the command can read as a flag or its program; put it after --`;
			out.positionals.push(a);
			continue;
		}
		if (a.variable) return `a variable in a flag (${t})`;
		if (t.startsWith("--")) {
			const eq = t.indexOf("=");
			const name = eq < 0 ? t.slice(2) : t.slice(2, eq);
			const kind = s.longArg[name];
			if (LONG_OPTIONAL_VALUE.has(name) && s.longNone.includes(name)) {
				const why2 = eq < 0 ? null : flagValue(`--${name}`, TEXT, t.slice(eq + 1));
				if (why2) return why2;
				out.given.add(name);
				continue;
			}
			if (s.longNone.includes(name)) {
				if (eq >= 0) return `${label} --${name} takes no value`;
				out.given.add(name);
				continue;
			}
			if (!kind) return `${label} --${name} is not on the flags allowed for ${label}`;
			if (eq < 0) i += 1;
			const value = eq < 0 ? args[i] : t.slice(eq + 1);
			const why = flagValue(`--${name}`, kind, value);
			if (why) return why;
			out.given.add(name);
			out.values.push({ name, value: typeof value === "string" ? value : value?.text ?? "" });
			continue;
		}
		if (s.numeric && /^-\d+$/.test(t)) continue;
		for (let k = 1; k < t.length; k += 1) {
			const c = t[k];
			if (s.shortNone.includes(c)) {
				out.given.add(c);
				continue;
			}
			const kind = s.shortArg[c];
			if (!kind) return `${label} -${c} is not on the flags allowed for ${label}`;
			const glued = t.slice(k + 1);
			if (!glued) i += 1;
			const value = glued ? glued : args[i];
			const why = flagValue(`-${c}`, kind, value);
			if (why) return why;
			out.given.add(c);
			out.values.push({ name: c, value: typeof value === "string" ? value : value?.text ?? "" });
			break;
		}
	}
	return out;
}
var JQ_OUTSIDE = /\$\s*(?:ENV|__prog_args)\b|\b(?:env|import|include|get_search_list|get_jq_origin|get_prog_origin|modulemeta|input_filename)\b/;
function jqProgramReason(program) {
	return program !== void 0 && JQ_OUTSIDE.test(program) ? `a jq program that reads the environment or a module (${program})` : null;
}
function pathsOk(paths, ctx) {
	for (const p of paths) {
		const why = pathOutside(p, ctx);
		if (why) return why;
	}
	return null;
}
var TEST_OPS = /* @__PURE__ */ new Set(["-b", "-c", "-d", "-e", "-f", "-g", "-h", "-k", "-L", "-n", "-p", "-r", "-s", "-S", "-t", "-u", "-w", "-x", "-z", "-O", "-G", "-N", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef", "-a", "-o"]);
var GIT_READ_FLAGS = {
	log: spec("p", { n: NUM, U: NUM, S: TEXT, G: TEXT }, ["oneline", "graph", "stat", "shortstat", "numstat", "name-only", "name-status", "no-merges", "merges", "first-parent", "reverse", "all", "patch", "follow", "no-color", "abbrev-commit", "decorate", "no-decorate", "no-ext-diff", "no-textconv"], { "max-count": NUM, skip: NUM, since: TEXT, until: TEXT, after: TEXT, before: TEXT, author: TEXT, grep: TEXT, unified: NUM, "diff-filter": TEXT }, true),
	diff: spec("pwbMR", { U: NUM }, ["stage", "stat", "shortstat", "numstat", "name-only", "name-status", "cached", "staged", "no-color", "patch", "merge-base", "ignore-all-space", "ignore-space-change", "find-renames", "check", "minimal", "no-renames", "no-ext-diff", "no-textconv"], { unified: NUM, "diff-filter": TEXT }),
	show: spec("ps", { U: NUM }, ["stat", "shortstat", "numstat", "name-only", "name-status", "oneline", "no-patch", "patch", "no-color", "abbrev-commit", "no-ext-diff", "no-textconv"], { unified: NUM }),
	status: spec("sb", {}, ["short", "branch", "porcelain", "long", "no-renames"]),
	"rev-parse": spec("q", {}, ["abbrev-ref", "short", "verify", "show-toplevel", "git-dir", "git-common-dir", "is-inside-work-tree", "quiet", "symbolic-full-name", "show-prefix"]),
	blame: spec("wseMCl", { L: TEXT }, ["porcelain", "line-porcelain", "show-email", "no-textconv"]),
	"ls-files": spec("cmodzs", {}, ["cached", "modified", "others", "deleted", "exclude-standard", "error-unmatch", "full-name", "stage"]),
	"merge-base": spec("a", {}, ["is-ancestor", "fork-point", "all", "octopus"]),
	grep: spec("nilLcwvEFPhHIz", { e: TEXT, A: NUM, B: NUM, C: NUM, m: NUM }, ["cached", "untracked", "name-only", "count", "or", "and", "not", "all-match", "line-number", "ignore-case", "files-with-matches", "word-regexp", "invert-match", "extended-regexp", "fixed-strings", "perl-regexp", "no-textconv"], { "max-depth": NUM, "max-count": NUM, context: NUM }, true),
	"cat-file": spec("tspe", {}, [])
};
var RAW_GIT = "raw git while the review gate is on: run the read as `node <plugin root>/skills/review-pr/scripts/git-read.mjs <verb> ...`, which runs git with global and system config off and every program key overridden (#5015)";
function gitReadArgsReason(words, ctx) {
	const sub = words[0]?.text ?? "";
	if (!Object.keys(GIT_READ_FLAGS).includes(sub)) return `git-read.mjs ${sub || "(no verb)"} is not a read on its list`;
	if (words.some((w) => w.variable || w.glob)) return "a variable or glob in a git-read.mjs call";
	const programs = ctx.gitPrograms ? ctx.gitPrograms() : [];
	if (programs === null) return "git reads while the repo git config cannot be read";
	if (programs.length) return `git reads while the repo git config sets ${programs.join(", ")} (a program git would run; unset it or review elsewhere)`;
	const p = parseFlags(`git-read.mjs ${sub}`, words.slice(1), GIT_READ_FLAGS[sub]);
	if (typeof p === "string") return p;
	const all = [...p.positionals, ...p.afterDash];
	const bad = all.find((w) => w.text.split(/[/:]/).includes("..") || w.text.startsWith(":"));
	if (bad) return `a path outside the repo or a :pathspec in git-read.mjs ${sub} (${bad.text})`;
	return pathsOk(all, ctx);
}
var GH_READ_FLAGS = {
	"pr view": spec("", {}, ["comments"], { json: TEXT }),
	"pr diff": spec("", {}, ["name-only", "patch", "stage"]),
	"pr checks": spec("", {}, ["required", "stage"], { json: TEXT }),
	"pr list": spec("", {}, [], { state: TEXT, limit: NUM, json: TEXT, base: TEXT, head: TEXT, author: TEXT }),
	"run view": spec("", {}, ["log-failed", "log", "stage"], { json: TEXT, job: NUM }),
	"run list": spec("", {}, [], { limit: NUM, json: TEXT, branch: TEXT, workflow: TEXT, status: TEXT }),
	"issue view": spec("", {}, ["comments"], { json: TEXT }),
	"issue list": spec("", {}, [], { state: TEXT, limit: NUM, json: TEXT, label: TEXT }),
	"repo view": spec("", {}, [], { json: TEXT })
};
var GH_READ_TARGETS = {
	"pr view": [0, 1],
	"pr diff": [1, 1],
	"pr checks": [1, 1],
	"pr list": [0, 0],
	"run view": [1, 1],
	"run list": [0, 0],
	"issue view": [1, 1],
	"issue list": [0, 0],
	"repo view": [0, 0]
};
var RAW_GH = "raw gh while the review gate is on: a raw gh call runs with the operator login. Run the read as `node <plugin root>/skills/review-pr/scripts/gh-read.mjs <noun> <verb> ...` (pr view|diff|checks|list, run view|list, issue view|list, repo view), which runs gh with no login and a read-only token (ORK_REVIEW_READ_TOKEN). Posting stays post-review.mjs behind --post.";
function ghReadArgsReason(words) {
	const key2 = `${words[0]?.text ?? ""} ${words[1]?.text ?? ""}`;
	if (!Object.keys(GH_READ_FLAGS).includes(key2)) return `gh-read.mjs ${key2.trim() || "(no verb)"} is not a read on its list`;
	if (words.some((w) => w.variable || w.glob)) return "a variable or glob in a gh-read.mjs call";
	if (words.some((w) => !/^[A-Za-z0-9_\-./:,]+$/.test(w.text))) return "a word in a gh-read.mjs call that is not plain";
	if (words.some((w) => w.text === "-")) return "a bare - in a gh-read.mjs call (a flag value, not stdin)";
	const p = parseFlags(`gh-read.mjs ${key2}`, words.slice(2), GH_READ_FLAGS[key2]);
	if (typeof p === "string") return p;
	if (p.given.size && [...p.given].some((g) => g.length === 1)) return `a short flag in gh-read.mjs ${key2}`;
	if (p.afterDash.length) return `-- in gh-read.mjs ${key2}`;
	const [min, max] = GH_READ_TARGETS[key2];
	if (p.positionals.length < min || p.positionals.length > max) return `gh-read.mjs ${key2} takes ${min === max ? min : `${min} to ${max}`} target word(s)`;
	return null;
}
var SKILL_SCRIPTS = {
	node: "collect-rules.mjs",
	python3: "verdict_writeback.py",
	bash: "resolve-target.sh"
};
function pathOutside(arg, ctx) {
	const t = arg.text;
	if (arg.variable) return `a variable in a path (${t})`;
	if (t.startsWith("~")) return `a tilde path (${t})`;
	if (t.split("/").some((c) => c === "..")) return `a .. path (${t})`;
	if (arg.glob) return `a glob in a path (${t}); name the file, or use rg -g`;
	if (!ctx.cwd) return "no cwd to resolve paths against";
	if (!inGitRepo(ctx.cwd, { home: ctx.home, temps: ctx.tempDirs ?? tempRoots(DEFAULT_TEMP(), ctx.realpath) })) return `the cwd (${ctx.cwd}) is in no git repo, so there is no repo to read`;
	const rootReal = ctx.realpath(posix4.normalize(ctx.cwd)).replace(/\/+$/, "");
	const homeReal = ctx.home ? ctx.realpath(posix4.normalize(ctx.home)) : "";
	if (rootReal === "" || homeReal && (homeReal === rootReal || homeReal.startsWith(`${rootReal}/`))) {
		return `the cwd (${ctx.cwd}) is the home dir or above it, not a repo`;
	}
	const abs = posix4.normalize(t.startsWith("/") ? t : `${ctx.cwd}/${t}`);
	const root = posix4.normalize(ctx.cwd);
	const inside = (p, base) => p === base || p.startsWith(`${base.replace(/\/$/, "")}/`);
	const real = ctx.realpath(abs);
	const temps = ctx.tempDirs ?? tempRoots(DEFAULT_TEMP(), ctx.realpath);
	const homes = ctx.home?.startsWith("/") ? tempRoots([ctx.home], ctx.realpath) : [];
	if (ctx.named === null || ctx.secret === null) return `an environment config path the gate cannot resolve (no cwd), so ${t} is not read`;
	const named = ctx.named ?? [];
	const secret = ctx.secret ?? [];
	if (underAny(abs, secret) || underAny(real, secret)) return `a config path the environment names (${t})`;
	const temp = (x) => underAny(x, temps) && !underAny(x, homes) && !underAny(x, named);
	if (!(inside(abs, root) && inside(real, ctx.realpath(root))) && !(temp(abs) && temp(real))) {
		return `a path outside the repo and the temp dir (${t})`;
	}
	return null;
}
var REF = /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/;
function writebackArgs(rest, ctx) {
	const words = [...rest];
	const at = words.findIndex((a) => a.text === "--entity-type");
	if (at >= 0) {
		if (!REF.test(words[at + 1]?.text ?? "") || words[at + 1].variable) return "verdict_writeback.py --entity-type needs a plain name";
		words.splice(at, 2);
	}
	if (words.length !== 1) return "verdict_writeback.py takes one review dir";
	const [d] = words;
	if (d.variable) {
		if (d.text !== "$CLAUDE_JOB_DIR") return `verdict_writeback.py takes "$CLAUDE_JOB_DIR" or a temp dir, not ${d.text}`;
		return ctx.jobOk === false ? "verdict_writeback.py: $CLAUDE_JOB_DIR is unset, or a dir Write may not use (HOME, a dotfile or .claude dir, or a git work tree)" : null;
	}
	const temps = ctx.tempDirs ?? tempRoots(DEFAULT_TEMP(), ctx.realpath);
	const temp = (x) => underAny(x, temps, true);
	return d.text.startsWith("/") && !d.text.split("/").includes("..") && temp(d.text) && temp(ctx.realpath(d.text)) ? null : `verdict_writeback.py takes "$CLAUDE_JOB_DIR" or a temp dir, not ${d.text}`;
}
function collectRulesArgs(rest, ctx) {
	for (let i = 0; i < rest.length; i += 1) {
		const t = rest[i].text;
		if (t === "--standards" || t === "--no-user") continue;
		const v = rest[i + 1];
		if (t === "--repo") {
			if (!v || v.variable || !v.text.startsWith("/") || v.text.split("/").includes("..")) return "collect-rules.mjs --repo needs the absolute repo root";
			const repo = ctx.realpath(posix4.normalize(v.text)).replace(/\/+$/, "");
			const cwd = ctx.realpath(posix4.normalize(ctx.cwd)).replace(/\/+$/, "");
			if (!repo || cwd !== repo) return `collect-rules.mjs --repo must be this repo, the cwd (${v.text})`;
			i += 1;
			continue;
		}
		if (["--default-branch", "--pr-base", "--base-ref"].includes(t)) {
			if (!v || v.variable || !REF.test(v.text)) return `collect-rules.mjs ${t} needs a plain ref`;
			i += 1;
			continue;
		}
		if (t === "--github-repo") {
			if (!v || v.variable || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(v.text) || v.text.includes("..")) return "collect-rules.mjs --github-repo needs owner/repo";
			i += 1;
			continue;
		}
		return `collect-rules.mjs ${t} is not on its flag list`;
	}
	return null;
}
function notAllowed(words, ctx) {
	const [first, ...args] = words;
	const cmd = first.text;
	if (/=/.test(cmd) && !first.text.startsWith("-")) return "an environment assignment";
	if (first.variable || first.glob) return "a command word built at run time";
	if (cmd === "sed") {
		const ok = args.length === 3 && args[0].text === "-n" && /^\d+(?:,\d+)?p$/.test(args[1].text) && !leadingGlob(args[2]);
		return ok ? pathOutside(args[2], ctx) : "sed other than sed -n 'N,Mp' <file>";
	}
	if (cmd === "test") {
		for (const a of args) {
			if (leadingGlob(a)) return `a glob at the start of a word (${a.text})`;
			if (a.text.startsWith("-") && !TEST_OPS.has(a.text)) return `test ${a.text} is not a test operator on the list`;
		}
		return pathsOk(args.filter((a) => !a.text.startsWith("-")), ctx);
	}
	if (cmd === "jq") {
		const rest = [];
		for (let i = 0; i < args.length; i += 1) {
			if (/^--(?:arg|argjson)$/.test(args[i].text)) {
				const pair = args.slice(i + 1, i + 3);
				if (pair.length < 2 || pair.some((w) => w.variable || leadingGlob(w))) return `jq ${args[i].text} needs a plain name and value`;
				i += 2;
				continue;
			}
			rest.push(args[i]);
		}
		const p = parseFlags("jq", rest, FLAGS.jq);
		if (typeof p === "string") return p;
		const [program, ...files] = [...p.positionals, ...p.afterDash];
		if (program?.variable) return `a variable as the jq program (${program.text})`;
		const envWhy = jqProgramReason(program?.text);
		if (envWhy) return envWhy;
		return pathsOk(files, ctx);
	}
	if (cmd === "gh") {
		let at = 0;
		while (at < args.length && /^(?:-R|--repo)$/.test(args[at].text)) at += 2;
		while (at < args.length && /^--repo=/.test(args[at].text)) at += 1;
		const lead = args.slice(0, at);
		if (lead.some((w) => w.variable || leadingGlob(w))) return "gh -R needs a plain owner/repo";
		const [sub, verb] = args.slice(at).map((a) => a.text);
		const key2 = sub === "api" ? "gh api" : `gh ${sub ?? ""} ${verb ?? ""}`;
		const s = FLAGS[key2];
		if (!s) return `${key2.trim()} is not a gh read on the list`;
		const rest = args.slice(at + (sub === "api" ? 1 : 2));
		const p = parseFlags(key2, rest, s);
		if (typeof p === "string") return p;
		if (p.afterDash.some((w) => w.variable)) return `a variable as a ${key2.trim()} argument`;
		for (const { name, value } of p.values) {
			const envWhy = name === "q" || name === "jq" ? jqProgramReason(value) : null;
			if (envWhy) return envWhy;
		}
		const apiWhy = sub === "api" ? ghApiParsed(p) : null;
		return apiWhy ?? RAW_GH;
	}
	if (cmd === "git") return RAW_GIT;
	if (cmd === "node" && /\/gh-read\.mjs$/i.test(args[0]?.text ?? "")) {
		if (!ctx.root || args[0].text !== `${ctx.root}/${GH_READ_REL}`) return "a gh-read.mjs other than the plugin's own copy";
		return ghReadArgsReason(args.slice(1));
	}
	if (cmd === "node" && /\/git-read\.mjs$/i.test(args[0]?.text ?? "")) {
		if (!ctx.root || args[0].text !== `${ctx.root}/${GIT_READ_REL}`) return "a git-read.mjs other than the plugin's own copy";
		return gitReadArgsReason(args.slice(1), ctx);
	}
	const flags = /^[a-z]+$/.test(cmd) ? FLAGS[cmd] : void 0;
	if (flags) {
		const p = parseFlags(cmd, args, flags);
		if (typeof p === "string") return p;
		if (cmd === "tr") return [...p.positionals, ...p.afterDash].some((a) => a.variable) ? "a variable in tr" : null;
		if (cmd === "awk") {
			const [program, ...files] = [...p.positionals, ...p.afterDash];
			if (!program || !isAwkFieldPrint(program.text)) return "an awk program other than a pure field print";
			return pathsOk(files, ctx);
		}
		const words2 = [...p.positionals, ...p.afterDash];
		if (cmd === "uniq" && words2.length > 1) return "uniq writing a file";
		const patternFirst = (cmd === "grep" || cmd === "rg") && !["e", "regexp", "files", "type-list"].some((f) => p.given.has(f));
		return pathsOk(patternFirst ? words2.slice(1) : words2, ctx);
	}
	const script = SKILL_SCRIPTS[cmd];
	if (script && ctx.root && args[0]?.text === `${ctx.root}/skills/review-pr/scripts/${script}`) {
		const rest = args.slice(1);
		if (rest.some((a) => a.glob)) return "a glob in a skill script call";
		if (script !== "verdict_writeback.py" && rest.some((a) => a.variable)) return "a variable in a skill script call";
		if (script === "verdict_writeback.py") return writebackArgs(rest, ctx);
		if (script === "collect-rules.mjs") return collectRulesArgs(rest, ctx);
		return null;
	}
	return `${cmd} is not on the read-only list`;
}
function allowlistReason(command, ctx) {
	const parsed = tokenizeAllowed(command);
	if (!parsed.ok) return parsed.why;
	if (parsed.commands.length === 0) return "an empty command";
	for (const words of parsed.commands) {
		const why = notAllowed(words, ctx);
		if (why) return why;
	}
	return null;
}
var ALLOW_DENY = "review-pr runs Bash only as simple read-only commands, each with only the flags on its list: a GitHub read only as one plain `node <plugin root>/skills/review-pr/scripts/gh-read.mjs <noun> <verb> ...` (pr view|diff|checks|list, run view|list, issue view|list, repo view; CI is the test evidence: gh-read.mjs pr checks, run view <id> --log-failed; never raw gh, no gh api), a git read only as one plain `node <plugin root>/skills/review-pr/scripts/git-read.mjs <verb> ...` (log, diff, show, status, rev-parse, blame, ls-files, merge-base, grep, cat-file; never raw git, no git fetch, and none while the repo git config names a program), jq, ls, cat, head, tail, wc, grep, rg, sed -n 'N,Mp', test, sort, uniq, cut, tr, nl, an awk field print, on paths in the repo or the temp dir, and the skill scripts by their pinned path. No project tests or builds, cd, assignments, subshells, expansions but a quoted '$NAME' after --, a jq program with env or $ENV, a glob in a path (use rg -g), a flag that follows links (rg -L, grep -R), or redirects but 2>/dev/null and 2>&1. Print what you need another way, or stop. Not allowed here";

// src/entries/skill.ts
var hooks = {
	"skill/review-post-gate": reviewPostGate
};
function getHook(name) {
	return hooks[name];
}
function listHooks() {
	return Object.keys(hooks);
}
export {
	buildContext,
	getHook,
	hooks,
	listHooks
};
