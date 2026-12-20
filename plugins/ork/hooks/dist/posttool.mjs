// OrchestKit Hooks - posttool bundle
// ork-build-id: b864396c5291ebca


// src/lib/output.ts
function outputSilentSuccess() {
	return { continue: true, suppressOutput: true };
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
function looksLikeIdentifier(s) {
	if (typeof s !== "string" || s.length === 0) return false;
	if (s.length > 200) return false;
	if (s.startsWith("{") || s.startsWith("[")) return false;
	if (s.includes("\0") || s.includes("/") || s.includes("\\")) return false;
	if (s.includes('"continue":') || s.includes('"suppressOutput":')) return false;
	if (s.startsWith(".") || s.startsWith("-")) return false;
	for (let i = 0; i < s.length; i++) {
		if (s.charCodeAt(i) < 32) return false;
	}
	return true;
}
function safeIdentifier(candidate, fallback) {
	if (looksLikeIdentifier(candidate)) return candidate;
	const repr = (JSON.stringify(candidate) ?? String(candidate)).slice(0, 120);
	process.stderr.write(
		`[orchestkit] safeIdentifier rejected suspicious value (likely envelope leak #1826): ${repr}
`
	);
	return fallback;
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
function getTempDir() {
	return os.tmpdir();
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
function getSessionTempDir(sessionId) {
	const safe = safeIdentifier(sessionId, "invalid");
	return path.join(getTempDir(), `claude-session-${safe}`);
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

// src/posttool/mcp-output-transform.ts
import { join as join7 } from "node:path";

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

// src/lib/headroom-store.ts
import {
	chmodSync,
	existsSync as existsSync4,
	lstatSync,
	mkdirSync as mkdirSync4,
	readdirSync,
	renameSync as renameSync3,
	statSync as statSync4,
	unlinkSync as unlinkSync2,
	writeFileSync as writeFileSync2
} from "node:fs";
import { createHash as createHash2, randomBytes } from "node:crypto";
import { homedir as homedir2 } from "node:os";
import { join as join6 } from "node:path";

// src/lib/session-state.ts
import { basename as basename2, dirname as dirname4, join as join5 } from "node:path";
import { homedir } from "node:os";
function stateRootDir(home = homedir()) {
	return join5(home, ".claude", "state", "orchestkit");
}

// src/lib/headroom-store.ts
var HASH_LEN = 12;
var HEADROOM_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
function getHeadroomDir(home = homedir2()) {
	return join6(stateRootDir(home), "headroom");
}
function hashContent(text) {
	return createHash2("sha256").update(text, "utf8").digest("hex").slice(0, HASH_LEN);
}
function stashPath(hash, home = homedir2()) {
	return join6(getHeadroomDir(home), `${hash}.txt`);
}
function stashOriginal(redactedText, home = homedir2()) {
	const hash = hashContent(redactedText);
	const path2 = stashPath(hash, home);
	if (existsSync4(path2)) {
		return { hash, path: path2, written: false };
	}
	atomicWriteSync(path2, redactedText);
	return { hash, path: path2, written: true };
}
function buildPointer(opts) {
	const { originalLen, keptLen, path: path2 } = opts;
	const between = Math.max(0, originalLen - keptLen);
	return `[Truncated ${originalLen.toLocaleString()}\u2192${keptLen.toLocaleString()} chars. Full output: Read ${path2} for the ${between.toLocaleString()} chars between.]`;
}
function ensurePrivateDir(dir) {
	const st = lstatSync(dir);
	if (st.isSymbolicLink() || !st.isDirectory()) {
		throw new Error(`headroom path is not a real directory: ${dir}`);
	}
	if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
		throw new Error(`headroom dir not owned by current uid: ${dir}`);
	}
	if ((st.mode & 63) !== 0) {
		chmodSync(dir, 448);
	}
}
function stashSecretResult(fullText, sessionId) {
	if (!looksLikeIdentifier(sessionId)) {
		throw new Error("refusing secret stash for invalid session id");
	}
	const hash = hashContent(fullText);
	const sessionDir = getSessionTempDir(sessionId);
	const dir = join6(sessionDir, "headroom");
	const path2 = join6(dir, `${hash}.txt`);
	mkdirSync4(dir, { recursive: true, mode: 448 });
	ensurePrivateDir(sessionDir);
	ensurePrivateDir(dir);
	if (existsSync4(path2)) {
		const st = lstatSync(path2);
		if (st.isSymbolicLink() || !st.isFile()) {
			throw new Error(`refusing non-regular stash path: ${path2}`);
		}
		if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
			throw new Error(`stash file not owned by current uid: ${path2}`);
		}
		if ((st.mode & 63) !== 0) {
			chmodSync(path2, 384);
		}
		return { hash, path: path2, written: false };
	}
	const tmpPath = `${path2}.tmp.${randomBytes(8).toString("hex")}`;
	try {
		writeFileSync2(tmpPath, fullText, { encoding: "utf8", mode: 384, flag: "wx" });
		renameSync3(tmpPath, path2);
	} catch (err) {
		try {
			unlinkSync2(tmpPath);
		} catch {
		}
		throw err;
	}
	return { hash, path: path2, written: true };
}
function buildSecretPointer(opts) {
	const { originalLen, keptLen, path: path2 } = opts;
	const between = Math.max(0, originalLen - keptLen);
	return `[Truncated ${originalLen.toLocaleString()}\u2192${keptLen.toLocaleString()} chars. Result matches a credential pattern; full output saved to ${path2} (mode 0600). Read or curl from that file for the ${between.toLocaleString()} chars between; do not paste its contents into the transcript.]`;
}

// src/lib/secret-patterns.ts
var SECRET_PATTERNS = [
	{ name: "github-token", re: /\b(?:gh[oprsu]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})\b/g },
	{ name: "gitlab-token", re: /\bgl(?:pat|ptt|dt|rt|oas|agent|imt|soat|cbt|ft|ffct)-[A-Za-z0-9_-]{20,100}\b/g },
	{ name: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{32,128}\b/g },
	{ name: "openai-key", re: /\bsk-(?:proj-[A-Za-z0-9_-]{40,200}|[A-Za-z0-9]{32,100})\b/g },
	{ name: "aws-access-key-id", re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ABIA|ACCA)[A-Z0-9]{16}\b/g },
	{ name: "slack-token", re: /\b(?:xox[abeprs]-[A-Za-z0-9-]{20,100}|xapp-\d-[A-Z0-9]+-\d+-[a-f0-9]{64})\b/g },
	{ name: "gcp-api-key", re: /\bAIza[A-Za-z0-9_-]{35}\b/g },
	{ name: "stripe-key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{24,}\b/g },
	{ name: "sendgrid-key", re: /\bSG\.[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{22,}/g },
	{ name: "tavily-key", re: /\btvly-[A-Za-z0-9]{20,}\b/g },
	{ name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
	// A header with a key body after it, so source that only names the header is left alone.
	{ name: "private-key", re: /-{5}BEGIN[A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-{5}[\s\S]{0,200}?[A-Za-z0-9+/=]{40,}[A-Za-z0-9+/=\s\\]{0,20000}(?:-{5}END[A-Z ]{0,40}-{5})?/g },
	{
		name: "aws-secret-access-key",
		re: /(?<=(?:aws[_-]?secret[_-]?access[_-]?key|secret[_-]?access[_-]?key)[\s:="',]{1,80})[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
		// The lookbehind runs at every position; without its key name it cannot match.
		requires: /secret[_-]?access[_-]?key/i
	},
	// Mask-only entries. Wider shapes the MCP transform used to keep in its own
	// list. The prefixes are not anchored on the left, so a credential directly
	// after other text is masked too; measured false positives are in the PR
	// that added them. Every one is linear on any input: the time budgets in
	// __tests__/lib/secret-patterns.test.ts and mcp-output-transform.test.ts
	// run each masker on long adversarial input.
	{ name: "aws-access-key-id", re: /(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g, maskOnly: true },
	{ name: "sk-key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/g, maskOnly: true, mcpOnly: true },
	// Stops where another GitHub token prefix starts, so two tokens written
	// together are two matches.
	{
		name: "github-token",
		re: /gh[pousr]_(?:(?!gh[pousr]_)[A-Za-z0-9]){36,}(?=gh[pousr]_|[^A-Za-z0-9]|$)/g,
		maskOnly: true
	},
	{ name: "slack-token", re: /xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g, maskOnly: true },
	// A match starts only where a run of base64url characters starts, the dot
	// is checked first, and one lookbehind finds the header, so it stays linear.
	{
		name: "jwt",
		re: /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?=\.)(?<=eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
		maskOnly: true,
		// Member chains in code match the same shape, so only the MCP transform reads it.
		mcpOnly: true
	},
	// The GitHub token shape the MCP transform used before the lists were
	// shared. Read beside the entry above, it still covers a token whose body
	// ends in another token prefix.
	{ name: "github-token-run", re: /gh[pousr]_[A-Za-z0-9]{36,}(?![A-Za-z0-9])/g, maskOnly: true, mcpOnly: true },
	// A private key header on its own, as the MCP transform matched it before
	// the lists were shared. Source code names this header, so the Bash and
	// Read masker keeps reading only the header-plus-body entry above.
	{ name: "private-key-header", re: /-{5}BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-{5}/g, maskOnly: true, mcpOnly: true },
	// The value follows whitespace, or a colon or an equals sign with optional
	// whitespace around it, on the same line or the next. Each branch has one
	// run of whitespace before a fixed character, so the pattern stays linear.
	{
		name: "bearer-token",
		re: /\b(?:authorization|bearer)\b(?:\s*[:=]\s*|\s+)[A-Za-z0-9._-]{20,}/gi,
		maskOnly: true,
		mcpOnly: true
	}
];
var GUARD_SECRET_PATTERNS = SECRET_PATTERNS.filter((p) => !p.maskOnly);
var MASKER_SECRET_PATTERNS = SECRET_PATTERNS.filter((p) => !p.mcpOnly);
function secretSpans(text, patterns) {
	const found = [];
	for (const { name, re, requires } of patterns) {
		if (requires && !requires.test(text)) continue;
		const global = re.flags.includes("g") ? re : new RegExp(re.source, `${re.flags}g`);
		for (const m of text.matchAll(global)) {
			if (m[0].length > 0) found.push({ start: m.index, end: m.index + m[0].length, name });
		}
	}
	found.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged = [];
	for (const span of found) {
		const last = merged[merged.length - 1];
		if (last && span.start <= last.end) {
			if (span.end > last.end) merged[merged.length - 1] = { ...last, end: span.end };
		} else {
			merged.push(span);
		}
	}
	return merged;
}
function maskSpans(text, spans, label) {
	let out = "";
	let at = 0;
	for (const span of spans) {
		out += text.slice(at, span.start) + label(span.name);
		at = span.end;
	}
	return out + text.slice(at);
}

// src/posttool/mcp-output-transform.ts
var DEFAULT_TRUNCATION_THRESHOLD = Number(process.env.ORCHESTKIT_MCP_TRUNCATION_THRESHOLD) || 2e3;
function headroomReversibleEnabled() {
	return process.env.ORK_HEADROOM_REVERSIBLE === "1";
}
function keepSecretResultsEnabled() {
	const raw = process.env.CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS;
	return typeof raw === "string" && /^(true|1|yes|on)$/i.test(raw.trim());
}
var EMPTY_EXEMPT_SET = /* @__PURE__ */ new Set();
function redactExemptTools() {
	const raw = process.env.ORK_MCP_REDACT_EXEMPT_TOOLS;
	if (!raw) return EMPTY_EXEMPT_SET;
	return new Set(
		raw.split(",").map((name) => name.trim()).filter((name) => name.length > 0)
	);
}
var CC_PERSIST_THRESHOLD = 5e4;
var MAX_META_RESULT_SIZE = 5e5;
var HEAD_CHARS = 1200;
var TAIL_CHARS = 600;
var EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,63}\b/g;
var PHONE_RE = /(?<!\d)(?:\+\d{1,3}[-.\s]?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|\(\d{3}\)[-.\s]?\d{3}[-.\s]?\d{4}|\d{3}[-.\s]\d{3}[-.\s]\d{4})\b/g;
var SECRET_PATTERNS2 = SECRET_PATTERNS.map(
	(p) => new RegExp(p.re.source, p.re.flags.replace("g", ""))
);
var SECRET_REQUIRES = SECRET_PATTERNS.map((p) => p.requires);
function looksSecretBearing(text) {
	return SECRET_PATTERNS2.some((re, i) => !(SECRET_REQUIRES[i] && !SECRET_REQUIRES[i].test(text)) && re.test(text)) || maskCredentialPairs(text) !== text;
}
var PAIR_CREDENTIAL_NAME_RE = /^(?:(?:proxy-)?authorization|x-api-key|api[-_]?key|x-auth-token|auth[-_]?token|access[-_]?token|refresh[-_]?token|id[-_]?token|session[-_]?token|security[-_]?token|x-amz-security-token|x-goog-api-key|client[-_]?secret|secret|password|passwd|cookie|set-cookie|private[-_]?key)$/i;
function maskCredentialPairs(text) {
	if (!/"(?:key|name)\\?"/i.test(text)) return text;
	return text.replace(/\{[^{}]{0,4096}\}/g, (obj) => {
		for (const q of ['"', '\\"']) {
			const qs = q === '"' ? '"' : '\\\\"';
			const nameRe = new RegExp(`${qs}(?:key|name)${qs}\\s*:\\s*${qs}([^"\\\\]{1,64})${qs}`, "i");
			const named = nameRe.exec(obj);
			if (!named || !PAIR_CREDENTIAL_NAME_RE.test(named[1])) continue;
			const body = q === '"' ? '(?:[^"\\\\]|\\\\.)+' : '(?:(?!\\\\")[^}])+';
			const valueRe = new RegExp(`(${qs}value${qs}\\s*:\\s*${qs})${body}(${qs})`, "gi");
			const masked = obj.replace(valueRe, "$1[REDACTED:credential]$2");
			if (masked !== obj) return masked;
		}
		return obj;
	});
}
var CREDENTIAL_PARAM_RE = /\b((?:x-amz-security-token|x-amz-signature|x-amz-credential|x-amz-content-sha256|x-goog-security-token|x-goog-signature|x-goog-credential|security[_-]?token|session[_-]?token|access[_-]?token|signature|sig)["']?\s*[=:]\s*["']?)[^\s"'&},]+/gi;
function scrubSecrets(text) {
	const out = maskSpans(text, secretSpans(text, SECRET_PATTERNS), () => "[REDACTED:credential]");
	return maskCredentialPairs(out.replace(CREDENTIAL_PARAM_RE, "$1[REDACTED:credential]"));
}
function redactPII(text) {
	let count = 0;
	const afterEmail = !text.includes("@") ? text : text.replace(EMAIL_RE, () => {
		count++;
		return "[REDACTED_EMAIL]";
	});
	const afterPhone = afterEmail.replace(PHONE_RE, (match) => {
		const digitCount = match.replace(/\D/g, "").length;
		if (digitCount < 10) return match;
		count++;
		return "[REDACTED_PHONE]";
	});
	return { text: afterPhone, redactionCount: count };
}
function extractMetaResultSize(output) {
	if (output == null || typeof output !== "object") return null;
	const meta = output._meta;
	if (meta == null || typeof meta !== "object") return null;
	const maxChars = meta["anthropic/maxResultSizeChars"];
	if (typeof maxChars !== "number" || maxChars <= 0) return null;
	return Math.min(maxChars, MAX_META_RESULT_SIZE);
}
function truncateOutput(text, sessionId, fullText = text) {
	const originalLength = text.length;
	if (originalLength <= DEFAULT_TRUNCATION_THRESHOLD) {
		return { text, originalLength, truncated: false };
	}
	const head = text.slice(0, HEAD_CHARS);
	const tail = text.slice(-TAIL_CHARS);
	const truncatedLength = HEAD_CHARS + TAIL_CHARS;
	if (looksSecretBearing(text)) {
		const scrubbed = scrubSecrets(text);
		const maskedNotStored = () => {
			const notice2 = `

[Result truncated from ${originalLength} chars to ${truncatedLength} chars; it held a credential, which was masked and not stored]

`;
			return { text: scrubbed.slice(0, HEAD_CHARS) + notice2 + scrubbed.slice(-TAIL_CHARS), originalLength, truncated: true };
		};
		if (!keepSecretResultsEnabled()) return maskedNotStored();
		try {
			const { hash, path: path2 } = stashSecretResult(fullText, sessionId);
			const pointer = buildSecretPointer({
				originalLen: originalLength,
				keptLen: truncatedLength,
				path: path2
			});
			return {
				text: `${scrubbed.slice(0, HEAD_CHARS)}

${pointer}

${scrubbed.slice(-TAIL_CHARS)}`,
				originalLength,
				truncated: true,
				stashHash: hash
			};
		} catch {
			return maskedNotStored();
		}
	}
	if (headroomReversibleEnabled() && !looksSecretBearing(text)) {
		try {
			const { hash, path: path2 } = stashOriginal(text);
			const pointer = buildPointer({ originalLen: originalLength, keptLen: truncatedLength, path: path2 });
			return { text: `${head}

${pointer}

${tail}`, originalLength, truncated: true, stashHash: hash };
		} catch {
		}
	}
	const notice = `

[Result truncated from ${originalLength} chars to ${truncatedLength} chars for context efficiency]

`;
	return {
		text: head + notice + tail,
		originalLength,
		truncated: true
	};
}
var SPLIT_WINDOW = 512;
function maskSplitSecrets(texts) {
	const out = [...texts];
	for (let i = 0; i < out.length - 1; i++) {
		const left = out[i].slice(-SPLIT_WINDOW);
		const right = out[i + 1].slice(0, SPLIT_WINDOW);
		const joined = left + right;
		let cutLeft = left.length;
		let cutRight = 0;
		for (const re of SECRET_PATTERNS2) {
			const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
			for (const m of joined.matchAll(new RegExp(re.source, flags))) {
				const start = m.index;
				const end = start + m[0].length;
				if (start < left.length && end > left.length) {
					cutLeft = Math.min(cutLeft, start);
					cutRight = Math.max(cutRight, end - left.length);
				}
			}
		}
		if (cutLeft < left.length) {
			const keep = out[i].length - left.length + cutLeft;
			out[i] = `${out[i].slice(0, keep)}[REDACTED:credential]`;
			out[i + 1] = `[REDACTED:credential]${out[i + 1].slice(cutRight)}`;
		}
	}
	return out;
}
function stringifyOutput(output) {
	if (typeof output === "string") return { text: output, splitMasked: false };
	if (output == null) return null;
	if (Array.isArray(output)) {
		const texts = output.filter((block) => {
			if (typeof block !== "object" || block === null) return false;
			return block.type === "text";
		}).map((block) => String(block.text || ""));
		if (texts.length === 0) return { text: JSON.stringify(output), splitMasked: false };
		const masked = maskSplitSecrets(texts);
		return { text: masked.join("\n"), splitMasked: masked.some((t, i) => t !== texts[i]) };
	}
	try {
		return { text: JSON.stringify(output), splitMasked: false };
	} catch {
		return null;
	}
}
function logTransform(entry) {
	const home = process.env.HOME || process.env.USERPROFILE || "";
	const logPath = join7(home, ".claude", "analytics", "mcp-transforms.jsonl");
	try {
		bufferWrite(logPath, `${JSON.stringify(entry)}
`);
	} catch {
	}
}
function mcpOutputTransform(input, ctx = NOOP_CTX) {
	const toolName = input.tool_name || "";
	if (!toolName.startsWith("mcp__")) {
		return outputSilentSuccess();
	}
	const rawOutput = input.tool_response ?? input.tool_output ?? input.tool_result;
	const stringified = stringifyOutput(rawOutput);
	const outputStr = stringified?.text ?? null;
	if (!outputStr || outputStr.length === 0) {
		return outputSilentSuccess();
	}
	const metaResultSize = extractMetaResultSize(rawOutput);
	const ccKeptLargeResult = metaResultSize != null || outputStr.length > CC_PERSIST_THRESHOLD;
	const redactionExempt = redactExemptTools().has(toolName);
	const { text: redacted, redactionCount } = redactionExempt ? { text: outputStr, redactionCount: 0 } : redactPII(outputStr);
	const credentialBearing = !redactionExempt && looksSecretBearing(redacted);
	let final;
	let originalLength;
	let truncated;
	let stashHash;
	if (ccKeptLargeResult) {
		final = credentialBearing ? scrubSecrets(redacted) : redacted;
		originalLength = redacted.length;
		truncated = false;
	} else {
		({ text: final, originalLength, truncated, stashHash } = truncateOutput(
			redacted,
			input.session_id || "",
			outputStr
		));
		if (!truncated && credentialBearing) final = scrubSecrets(redacted);
	}
	const credentialMasked = !truncated && (credentialBearing || !redactionExempt && stringified.splitMasked);
	if (!truncated && redactionCount === 0 && !credentialMasked) {
		return outputSilentSuccess();
	}
	logTransform({
		timestamp: (/* @__PURE__ */ new Date()).toISOString(),
		tool_name: toolName,
		session_id: input.session_id || "",
		original_length: originalLength,
		final_length: final.length,
		truncated,
		pii_redactions: redactionCount
	});
	ctx.log(
		"mcp-output-transform",
		`Transformed ${toolName}: ${originalLength}\u2192${final.length} chars, ${redactionCount} PII redactions` + (stashHash ? `, reversible stash ${stashHash}` : ""),
		truncated || redactionCount > 0 ? "info" : "debug"
	);
	return {
		continue: true,
		suppressOutput: true,
		hookSpecificOutput: {
			hookEventName: "PostToolUse",
			updatedToolOutput: final
		}
	};
}

// src/posttool/secret-handler.ts
import { join as join8 } from "node:path";
function maskSecrets(value, hits) {
	if (typeof value === "string") {
		const spans = secretSpans(value, MASKER_SECRET_PATTERNS);
		for (const { name } of spans) hits.set(name, (hits.get(name) ?? 0) + 1);
		return maskSpans(value, spans, (name) => `[REDACTED:${name}]`);
	}
	if (Array.isArray(value)) return value.map((v) => maskSecrets(v, hits));
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskSecrets(v, hits)]));
	}
	return value;
}
function secretHandler(input, ctx = NOOP_CTX) {
	const mode = (process.env.ORK_SECRET_HOOK ?? "").toUpperCase();
	if (mode === "OFF") return outputSilentSuccess();
	const hits = /* @__PURE__ */ new Map();
	const masked = maskSecrets(input.tool_response, hits);
	if (hits.size === 0) return outputSilentSuccess();
	bufferWrite(
		join8(safeProjectDir(), ".claude", "state", "secret-audit.jsonl"),
		`${JSON.stringify({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), tool: input.tool_name, mode: mode || "REDACT", hits: Object.fromEntries(hits) })}
`
	);
	ctx.log("secret-handler", `${input.tool_name}: ${[...hits.keys()].join(",")}`, "warn");
	if (mode === "AUDIT") return outputSilentSuccess();
	return {
		continue: true,
		suppressOutput: true,
		hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: masked }
	};
}

// src/entries/posttool.ts
var supportsMcpKeepSecretResults = true;
var hooks = {
	"posttool/mcp-output-transform": mcpOutputTransform,
	"posttool/secret-handler": secretHandler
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
	listHooks,
	supportsMcpKeepSecretResults
};
