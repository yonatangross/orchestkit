// OrchestKit Hooks - pretool bundle


// src/lib/output.ts
function outputSilentSuccess() {
	return { continue: true, suppressOutput: true };
}
function decisionBlock(reason) {
	return { continue: true, decision: "block", reason };
}
function outputElicitationBlock(reason) {
	return decisionBlock(reason);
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
function outputAsk(reason) {
	return {
		continue: true,
		suppressOutput: true,
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "ask",
			permissionDecisionReason: reason
		}
	};
}
function outputDefer(reason) {
	return {
		continue: true,
		suppressOutput: true,
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "defer",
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
var joinPath = path.join;
var pathSeparator = path.sep;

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

// src/lib/shell-words.ts
var LITERAL_DOLLAR = "\0";
var newSegment = () => ({
	words: [],
	writes: [],
	piped: false,
	hereStrings: [],
	heredocBodies: [],
	heredocExpands: [],
	start: 0,
	end: 0
});
var SEPARATORS = /* @__PURE__ */ new Set([";", "\n", "&", "|", "(", ")"]);
function readCommand(command) {
	const segments2 = [];
	let seg = newSegment();
	let word = "";
	let hasWord = false;
	let redirect = null;
	let heredocDash = false;
	let segStart = -1;
	let wordQuoted = false;
	const heredocs = [];
	const endWord = () => {
		if (!hasWord) return;
		if (redirect === "write") seg.writes.push(word);
		else if (redirect === "heredoc") heredocs.push({ delimiter: word, dash: heredocDash, quoted: wordQuoted, seg });
		else if (redirect === "herestring") seg.hereStrings.push(word);
		else if (redirect === null) seg.words.push(word);
		redirect = null;
		word = "";
		hasWord = false;
		wordQuoted = false;
	};
	const endSegment = (piped, end) => {
		endWord();
		seg.piped = piped;
		seg.start = segStart < 0 ? end : segStart;
		seg.end = end;
		if (seg.words.length > 0 || seg.writes.length > 0 || seg.hereStrings.length > 0) segments2.push(seg);
		seg = newSegment();
		segStart = -1;
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (segStart < 0 && c !== " " && c !== "	" && !SEPARATORS.has(c)) segStart = i;
		if (c === "'") {
			const end = command.indexOf("'", i + 1);
			if (end < 0) return null;
			word += command.slice(i + 1, end).replaceAll("$", LITERAL_DOLLAR);
			hasWord = true;
			wordQuoted = true;
			i = end;
		} else if (c === '"') {
			let j = i + 1;
			for (; j < command.length && command[j] !== '"'; j++) {
				if (command[j] === "\\" && '"\\$`\n'.includes(command[j + 1] ?? "")) {
					j++;
					word += command[j] === "$" ? LITERAL_DOLLAR : command[j];
				} else {
					word += command[j];
				}
			}
			if (j >= command.length) return null;
			hasWord = true;
			wordQuoted = true;
			i = j;
		} else if (c === "\\") {
			const next = command[++i];
			if (next !== void 0 && next !== "\n") {
				word += next === "$" ? LITERAL_DOLLAR : next;
				hasWord = true;
				wordQuoted = true;
			}
		} else if (c === "#" && !hasWord) {
			const end = command.indexOf("\n", i);
			i = end < 0 ? command.length : end - 1;
		} else if (c === "$" && command[i + 1] === "(") {
			let depth = 0;
			let j = i + 1;
			for (; j < command.length; j++) {
				const ch = command[j];
				if (ch === "'" || ch === '"') {
					let k = j + 1;
					while (k < command.length && command[k] !== ch) k += ch === '"' && command[k] === "\\" ? 2 : 1;
					if (k >= command.length) return null;
					j = k;
				} else if (ch === "\\") j++;
				else if (ch === "(") depth++;
				else if (ch === ")" && --depth === 0) break;
			}
			if (j >= command.length) return null;
			word += command.slice(i, j + 1);
			hasWord = true;
			i = j;
		} else if (c === ">") {
			const fd = /^\d$/.test(word) ? word : "1";
			if (/^\d$/.test(word)) {
				word = "";
				hasWord = false;
				wordQuoted = false;
			}
			endWord();
			if (command[i + 1] === ">" || command[i + 1] === "|") i++;
			if (command[i + 1] === "&") {
				i++;
				redirect = "read";
			} else {
				redirect = fd === "1" ? "write" : "other";
			}
		} else if (c === "<") {
			endWord();
			if (command[i + 1] === "<" && command[i + 2] !== "<") {
				i++;
				heredocDash = command[i + 1] === "-";
				if (heredocDash) i++;
				redirect = "heredoc";
			} else {
				const here = command[i + 1] === "<" && command[i + 2] === "<";
				while (command[i + 1] === "<") i++;
				redirect = here ? "herestring" : "read";
			}
		} else if (c === " " || c === "	") {
			endWord();
		} else if (SEPARATORS.has(c)) {
			const doubled = (c === "|" || c === "&") && command[i + 1] === c;
			endSegment(c === "|" && !doubled, i);
			if (doubled) i++;
			if (c === "\n" && heredocs.length > 0) {
				let next = i + 1;
				let last = i;
				for (const heredoc of heredocs.splice(0)) {
					const first = next;
					let terminator = -1;
					const ends = (line) => (heredoc.dash ? line.replace(/^\t+/, "") : line) === heredoc.delimiter;
					while (terminator < 0 && next <= command.length) {
						const newline = command.indexOf("\n", next);
						last = newline < 0 ? command.length : newline;
						if (ends(command.slice(next, last))) terminator = next;
						next = last + 1;
					}
					const bodyEnd = terminator < 0 ? command.length : terminator - 1;
					heredoc.seg.heredocBodies.push(bodyEnd > first ? command.slice(first, bodyEnd) : "");
					heredoc.seg.heredocExpands.push(!heredoc.quoted);
				}
				i = last;
			}
		} else {
			word += c;
			hasWord = true;
		}
	}
	endSegment(false, command.length);
	return segments2;
}
var COMMAND_OPENERS = /* @__PURE__ */ new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
var WRAPPER_ARGS = {
	sudo: { valued: ["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U", "-D", "-R"], positional: 0 },
	doas: { valued: ["-u", "-C"], positional: 0 },
	env: { valued: ["-u", "-C", "-S"], positional: 0 },
	nohup: { valued: [], positional: 0 },
	time: { valued: ["-f", "-o"], positional: 0 },
	command: { valued: [], positional: 0 },
	nice: { valued: ["-n"], positional: 0 },
	exec: { valued: ["-a"], positional: 0 },
	timeout: { valued: ["-s", "-k"], positional: 1 },
	stdbuf: { valued: ["-i", "-o", "-e"], positional: 0 },
	ionice: { valued: ["-c", "-n", "-p", "-t"], positional: 0 }
};
var SHELL_VALUED_LONG = /* @__PURE__ */ new Set(["--rcfile", "--init-file"]);
var STDIN_PATHS = /* @__PURE__ */ new Set(["-", "/dev/stdin", "/dev/fd/0"]);
function shellProgram(args) {
	let i = 0;
	let wantsCommand = false;
	let wantsStdin = false;
	while (i < args.length) {
		const word2 = args[i];
		if (word2 === "--") {
			i++;
			break;
		}
		if (word2 === "-" || !/^[-+]/.test(word2)) break;
		i++;
		if (word2.startsWith("--")) {
			if (SHELL_VALUED_LONG.has(word2)) i++;
			continue;
		}
		const letters = word2.slice(1);
		if (word2[0] === "-" && letters.includes("c")) wantsCommand = true;
		if (word2[0] === "-" && letters.includes("s")) wantsStdin = true;
		i += [...letters].filter((letter) => letter === "o" || letter === "O").length;
	}
	const word = args[i];
	const operand = word === void 0 ? -1 : i;
	if (wantsCommand) return { command: word ?? null, scriptFile: false, operand };
	if (wantsStdin || word === void 0 || STDIN_PATHS.has(word)) return { command: null, scriptFile: false, operand };
	return { command: null, scriptFile: true, operand };
}
var readsScriptFromStdin = (args) => {
	const { command, scriptFile } = shellProgram(args);
	return command === null && !scriptFile;
};
function programOf(words) {
	let i = 0;
	for (; ; ) {
		while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || COMMAND_OPENERS.has(words[i]))) i++;
		const spec2 = WRAPPER_ARGS[(words[i] ?? "").split("/").pop() ?? ""];
		if (!spec2) break;
		i++;
		let positional = spec2.positional;
		while (i < words.length) {
			const w = words[i];
			if (w === "--") {
				i++;
				break;
			}
			if (w.startsWith("-") && w.length > 1) {
				i += spec2.valued.includes(w) ? 2 : 1;
			} else if (positional > 0) {
				positional--;
				i++;
			} else break;
		}
	}
	const program = (words[i] ?? "").split("/").pop() ?? "";
	return { program, args: words.slice(i + 1) };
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

// src/permission/defer-candidates.ts
var SHELLS = /* @__PURE__ */ new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);
var XARGS_VALUED = /* @__PURE__ */ new Set(["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a", "-J", "-S"]);
var MAX_DEPTH = 5;
var BARE_EXPANSION = /^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\([\s\S]*\))$/;
var plain = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
var ASSIGNMENT = /(^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=(?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\$\((?:[^()]|\([^()]*\))*\)|\\[\s\S]|[^\s;&|()'"\\])*/g;
var redact = (text) => text.replace(ASSIGNMENT, "$1$2=***");
var liveBody = (body) => body.replaceAll("\\$", LITERAL_DOLLAR).replaceAll("\\`", "");
function substitutionBodies(word) {
	const bodies = [];
	let from = 0;
	for (; ; ) {
		const at = word.indexOf("$(", from);
		if (at < 0) return bodies;
		let depth = 0;
		let j = at + 1;
		for (; j < word.length; j++) {
			const ch = word[j];
			if (ch === "'" || ch === '"') {
				const close = word.indexOf(ch, j + 1);
				if (close < 0) {
					j = word.length;
					break;
				}
				j = close;
			} else if (ch === "\\") j++;
			else if (ch === "(") depth++;
			else if (ch === ")" && --depth === 0) break;
		}
		bodies.push(word.slice(at + 2, j));
		if (j >= word.length) return bodies;
		from = j + 1;
	}
}
function backtickBodies(command) {
	return [...command.matchAll(/`((?:[^`\\]|\\.)*)`/g)].map((match) => match[1]);
}
function xargsChild(args) {
	let i = 0;
	while (i < args.length) {
		const word = args[i];
		if (word === "--") {
			i++;
			break;
		}
		if (!word.startsWith("-") || word.length === 1) break;
		i += XARGS_VALUED.has(word) ? 2 : 1;
	}
	return args.slice(i);
}
function isLookup(skipped) {
	const at = skipped.indexOf("command");
	return at >= 0 && skipped.slice(at + 1).some((word) => /^-[A-Za-z]*[vV][A-Za-z]*$/.test(word));
}
function scanXargs(args, depth, out) {
	const child = xargsChild(args);
	const { program, args: childArgs } = programOf(child);
	const at = child.length - childArgs.length - 1;
	if (at >= 0 && BARE_EXPANSION.test(child[at])) out.opaque ??= redact(plain(child.join(" ")));
	if (!program) return;
	const text = plain([program, ...childArgs].join(" "));
	out.found.push({ text, source: redact(text) });
	if (SHELLS.has(program)) {
		const script = shellProgram(childArgs).command;
		if (script !== null) scan(plain(script), depth + 1, true, out);
	} else if (program === "eval" && childArgs.length > 0) {
		scan(plain(childArgs.join(" ")), depth + 1, true, out);
	} else if (program === "xargs") {
		if (depth + 1 >= MAX_DEPTH) out.opaque ??= redact(text);
		else scanXargs(childArgs, depth + 1, out);
	}
}
function laterStdinShell(segments2, at) {
	return segments2.findIndex((s, k) => {
		if (k <= at) return false;
		const { program, args } = programOf(s.words);
		return SHELLS.has(program) && readsScriptFromStdin(args) && s.heredocBodies.length === 0 && s.hereStrings.length === 0;
	});
}
var PASSTHROUGH = /* @__PURE__ */ new Set(["cat", "tee"]);
var isCarrier = (program) => PASSTHROUGH.has(program) || program === "}";
function pipelineToShell(segments2, at) {
	let rewritten = !PASSTHROUGH.has(programOf(segments2[at].words).program);
	for (let k = at + 1; k < segments2.length && segments2[k - 1].piped; k++) {
		const { program, args } = programOf(segments2[k].words);
		if (SHELLS.has(program) && readsScriptFromStdin(args)) return { shell: true, rewritten };
		if (!PASSTHROUGH.has(program)) rewritten = true;
	}
	return { shell: false, rewritten };
}
function scan(command, depth, nested, out) {
	const whole = command.trim();
	if (whole) out.found.push({ text: whole, source: redact(whole) });
	if (depth >= MAX_DEPTH) {
		out.opaque ??= redact(whole);
		return;
	}
	for (const body of backtickBodies(command)) scan(body, depth + 1, true, out);
	const segments2 = readCommand(command);
	if (!segments2) {
		for (const part of command.split(/\n|;|&&|\|\||\|/)) {
			const trimmed = part.trim();
			if (trimmed) out.found.push({ text: trimmed, source: redact(trimmed) });
		}
		return;
	}
	for (const [at, segment] of segments2.entries()) {
		for (const word of [...segment.words, ...segment.writes, ...segment.hereStrings]) {
			for (const body of substitutionBodies(word)) scan(body, depth + 1, true, out);
		}
		segment.heredocBodies.forEach((body, i) => {
			if (!segment.heredocExpands[i]) return;
			const live = liveBody(body);
			for (const inner of [...substitutionBodies(live), ...backtickBodies(live)]) scan(inner, depth + 1, true, out);
		});
		const own = programOf(segment.words);
		const piped = SHELLS.has(own.program) && readsScriptFromStdin(own.args) ? { shell: true, rewritten: false } : pipelineToShell(segments2, at);
		const shellAt = !piped.shell && (segment.hereStrings.length > 0 || segment.heredocBodies.length > 0) ? laterStdinShell(segments2, at) : -1;
		const route = shellAt >= 0 ? { shell: true, rewritten: segments2.slice(at, shellAt).some((s) => !isCarrier(programOf(s.words).program)) } : piped;
		if (route.shell) {
			for (const text of segment.hereStrings) scan(plain(text), depth + 1, true, out);
			for (const text of segment.heredocBodies) scan(text, depth + 1, true, out);
			if (route.rewritten && (segment.hereStrings.length > 0 || segment.heredocBodies.length > 0)) {
				out.opaque ??= redact(command.slice(segment.start, segment.end).trim());
			}
		}
		const { program, args } = programOf(segment.words);
		if (!program) continue;
		const source = redact(command.slice(segment.start, segment.end).trim());
		const programAt = segment.words.length - args.length - 1;
		if (isLookup(segment.words.slice(0, programAt))) continue;
		out.found.push({ text: plain([program, ...args].join(" ")), source });
		if (nested && BARE_EXPANSION.test(segment.words[programAt])) out.opaque ??= source;
		if (SHELLS.has(program)) {
			const script = shellProgram(args).command;
			if (script !== null) scan(plain(script), depth + 1, true, out);
		} else if (program === "eval" && args.length > 0) {
			scan(plain(args.join(" ")), depth + 1, true, out);
		} else if (program === "xargs") {
			scanXargs(args, depth, out);
		}
	}
}
function commandCandidates(command) {
	const out = { found: [], opaque: null };
	scan(command, 0, false, out);
	return out;
}

// src/permission/headless-defer.ts
var HOOK_NAME = "headless-defer";
var DEFAULT_DEFER_PATTERNS = [
	"Bash(git push --force*)",
	"Bash(git push -f*)",
	"Bash(npm publish*)",
	"Bash(npx wrangler deploy*)",
	"Bash(terraform apply*)",
	"Bash(kubectl apply*)",
	"Bash(kubectl delete*)",
	"Bash(docker push*)",
	"Bash(alembic upgrade head*)",
	"Bash(gh pr merge*)",
	"Bash(gh release create*)"
];
var MAX_PATTERN_LENGTH = 256;
var MAX_PATTERN_WILDCARDS = 16;
function getDeferPatterns(ctx) {
	const extra = (process.env.ORCHESTKIT_DEFER_TOOLS ?? "").split(",").map((p) => p.trim()).filter(Boolean);
	const kept = extra.filter((pattern) => {
		const wildcards = pattern.split("*").length - 1;
		if (pattern.length <= MAX_PATTERN_LENGTH && wildcards <= MAX_PATTERN_WILDCARDS) return true;
		ctx.log(HOOK_NAME, `ignored an ORCHESTKIT_DEFER_TOOLS pattern over the cap (${pattern.length} characters, ${wildcards} wildcards; max ${MAX_PATTERN_LENGTH} and ${MAX_PATTERN_WILDCARDS})`, "warn");
		return false;
	});
	return [...DEFAULT_DEFER_PATTERNS, ...kept];
}
function matchesPattern(toolName, command, pattern) {
	const parenIdx = pattern.indexOf("(");
	if (parenIdx === -1) {
		return toolName === pattern;
	}
	const patternTool = pattern.slice(0, parenIdx);
	if (toolName !== patternTool) return false;
	return globMatch(pattern.slice(parenIdx + 1, -1), command);
}
function globMatch(glob, text) {
	let g = 0;
	let t = 0;
	let star = -1;
	let mark = 0;
	while (t < text.length) {
		if (g < glob.length && glob[g] === "*") {
			star = g++;
			mark = t;
		} else if (g < glob.length && glob[g] === text[t]) {
			g++;
			t++;
		} else if (star !== -1) {
			g = star + 1;
			t = ++mark;
		} else {
			return false;
		}
	}
	while (g < glob.length && glob[g] === "*") g++;
	return g === glob.length;
}
var HEADLESS_ENTRYPOINTS = /* @__PURE__ */ new Set(["sdk-cli", "sdk-ts", "sdk-py"]);
function isHeadless(env = process.env) {
	return Boolean(env.CLAUDE_HEADLESS) || Boolean(env.CLAUDE_NONINTERACTIVE) || HEADLESS_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT ?? "");
}
function headlessDefer(input, ctx = NOOP_CTX) {
	if (!isHeadless()) {
		return outputSilentSuccess();
	}
	const toolName = input.tool_name || "";
	const command = input.tool_input?.command || "";
	const patterns = getDeferPatterns(ctx);
	const { found, opaque } = toolName === "Bash" ? commandCandidates(command) : { found: [{ text: command, source: command }], opaque: null };
	for (const pattern of patterns) {
		const hit = found.find((candidate) => matchesPattern(toolName, candidate.text, pattern));
		if (hit !== void 0) {
			const reason = `Deferred for human approval: ${toolName}(${hit.source.slice(0, 80)})`;
			ctx.log(HOOK_NAME, reason);
			return outputDefer(reason);
		}
	}
	if (opaque !== null) {
		const reason = `Deferred for human approval: ${toolName}(${opaque.slice(0, 80)}) runs text that is not in the command`;
		ctx.log(HOOK_NAME, reason);
		return outputDefer(reason);
	}
	return outputSilentSuccess();
}

// src/lib/delete-scope.ts
import { existsSync as existsSync4, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename as basename2, dirname as dirname4, join as join5, resolve as resolve2, sep } from "node:path";
function worktreeRoot(start) {
	let dir = resolve2(start);
	while (!existsSync4(join5(dir, ".git"))) {
		const up = dirname4(dir);
		if (up === dir) return resolve2(start);
		dir = up;
	}
	return dir;
}
var PROJECT_MARKERS = [".git", "package.json", "pyproject.toml", "go.mod", "Cargo.toml"];
var isProject = (dir) => PROJECT_MARKERS.some((m) => existsSync4(join5(dir, m)));
function deleteRoots(launchDir, cwd, added) {
	const launch = worktreeRoot(launchDir);
	const roots = [...isProject(launch) ? [launch] : [], ...added];
	const here = worktreeRoot(cwd);
	if (existsSync4(join5(here, ".git"))) roots.push(here);
	return roots.map((r) => resolve2(r)).filter((r) => r !== resolve2(homedir()) && r !== sep);
}
var CACHED = 4096;
var pathProbe = (step = () => {
}) => ({ cache: /* @__PURE__ */ new Map(), step });
function real(path2, probe) {
	if (path2.length > 4096) {
		const cut = Math.max(path2.lastIndexOf("/", 4096), 0);
		return join5(real(path2.slice(0, cut) || "/", probe), path2.slice(cut + 1));
	}
	const missing = [];
	let dir = path2;
	let found = probe.cache.get(dir);
	while (found === void 0) {
		probe.step();
		try {
			found = realpathSync(dir);
		} catch {
			const up = dirname4(dir);
			if (up === dir) found = dir;
			else {
				missing.push(dir);
				dir = up;
				found = probe.cache.get(dir);
			}
		}
	}
	if (probe.cache.size < CACHED) probe.cache.set(dir, found);
	for (let i = missing.length - 1; i >= 0; i--) {
		found = join5(found, basename2(missing[i]));
		if (probe.cache.size < CACHED) probe.cache.set(missing[i], found);
	}
	return found;
}
function resolveTarget(word, cwd) {
	const expanded = word.replace(/^~(?=$|\/)/, homedir()).replace(/^\$(?:HOME\b|\{HOME\})/, homedir()).replace(/^\$(?:PWD\b|\{PWD\})/, cwd ?? "$PWD").replace(/^\$(?:TMPDIR\b|\{TMPDIR\})/, tmpdir());
	if (/[$`]/.test(expanded) || expanded.startsWith("~")) return null;
	const literal = expanded.replaceAll(LITERAL_DOLLAR, "$");
	const glob = literal.search(/[*?[{]/);
	const path2 = glob < 0 ? literal : literal.slice(0, literal.lastIndexOf("/", glob) + 1) || ".";
	if (!path2.startsWith("/") && cwd === null) return null;
	const absolute = resolve2(cwd ?? "/", path2);
	return glob < 0 ? absolute : join5(absolute, "_");
}
var inside = (path2, root) => path2.startsWith(root.endsWith(sep) ? root : root + sep);
function isDisposableOrInside(target, roots, probe = pathProbe()) {
	const path2 = real(target, probe);
	const allowed = [...roots, tmpdir(), "/tmp", "/var/tmp"].map((r) => real(resolve2(r), probe));
	return allowed.some((root) => inside(path2, root));
}

// src/lib/shell-tree.ts
var reserved = [
	"{",
	"}",
	"if",
	"then",
	"elif",
	"else",
	"fi",
	"for",
	"while",
	"until",
	"do",
	"done",
	"select",
	"case",
	"esac",
	"in",
	"[[",
	"]]",
	"function",
	"coproc",
	"!",
	"time"
];
function requireSyntax(ok) {
	if (!ok) throw new SyntaxError();
}
function checkBraceWord(text, bare) {
	const open = text.indexOf("{"), close = text.lastIndexOf("}");
	if (open >= 0 && close > open && /,|\.\./.test(text.slice(open + 1, close))) {
		requireSyntax(!/[$<>]\(|`|\$\{(?![a-zA-Z_]\w*\})/.test(text));
	}
	if (!bare) return;
	const plain5 = text.replace(/\$\{[a-zA-Z_]\w*\}/g, "@");
	requireSyntax(/[{}]/.test(plain5) && !/['"`\\#()[\]]|\$(?![a-zA-Z_])/.test(plain5));
	for (const [, body] of plain5.matchAll(/\{([^{}]*)\}/g)) {
		if (body.includes("..") && !body.includes(",")) {
			requireSyntax(/^(?:[+-]?\d+\.\.[+-]?\d+|[a-z]\.\.[a-z]|[A-Z]\.\.[A-Z])(?:\.\.[+-]?\d+)?$/.test(body));
		}
	}
}
function ansi(text) {
	requireSyntax(/^[ -~]*$/.test(text));
	return text.replace(/\\(x[\da-fA-F]{2}|[0-7]{3}|.)/g, (_, code) => {
		if (/^[nt\\'"]$/.test(code)) return code === "n" ? "\n" : code === "t" ? "	" : code;
		const byte = code[0] === "x" ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 8);
		requireSyntax(code.length === 3 && byte > 0 && byte < 128);
		return String.fromCharCode(byte);
	});
}
function readTree(source) {
	let remaining = 262144;
	function charge(cost, depth) {
		remaining -= cost;
		requireSyntax(remaining >= 0 && depth <= 32);
	}
	function reader(s, level) {
		charge(s.length, level);
		let i = 0;
		let context;
		let pending = [];
		function joined(pos) {
			while (s[pos] === "\\" && s[pos + 1] === "\n") pos += 2;
			return pos;
		}
		function endOf(text) {
			let pos = i;
			for (let j = 0; j < text.length; j++) {
				if (j) pos = joined(pos);
				if (s[pos++] !== text[j]) return -1;
			}
			return pos;
		}
		const at = (text) => endOf(text) >= 0;
		function take(...choices) {
			for (const text of choices) {
				const end = endOf(text);
				if (end >= 0) {
					i = end;
					return text;
				}
			}
			return "";
		}
		function match(re) {
			re.lastIndex = i;
			const token = re.exec(s)?.[0] ?? "";
			i += token.length;
			return token;
		}
		function space() {
			match(/(?:[ \t]|\\\n)*(?:#[^\n]*)?/y);
		}
		const processAt = (pos) => (s[pos] === "<" || s[pos] === ">") && s[joined(pos + 1)] === "(";
		function boundary(end) {
			const next = joined(end);
			requireSyntax(!processAt(next));
			return next === s.length || /[ \t\n;&|()<>]/.test(s[next]);
		}
		const keyword = (k) => at(k) && boundary(endOf(k));
		const takeKeyword = (k) => keyword(k) && take(k);
		function descriptor() {
			if (!/[\d{]/.test(s[i] ?? "")) return "";
			let end = i, fd = "";
			while (end < s.length && /[\w{}]/.test(s[end])) {
				fd += s[end];
				end = joined(end + 1);
			}
			requireSyntax(s[end] !== "[" || !/^\{[a-zA-Z_]\w*$/.test(fd));
			if (!/^(?:\d+|\{[a-zA-Z_]\w*\})$/.test(fd) || !/[<>]/.test(s[end] ?? "") || processAt(end)) return "";
			requireSyntax(fd[0] === "{" || Number(fd) <= 2147483647);
			i = end;
			return fd;
		}
		function hereLine(expands) {
			let line = "";
			for (; ; ) {
				requireSyntax(i < s.length);
				const nl = s.indexOf("\n", i);
				const end = nl < 0 ? s.length : nl;
				let slash = end;
				while (slash > i && s[slash - 1] === "\\") slash--;
				const join8 = expands && nl >= 0 && (end - slash) % 2 === 1;
				line += s.slice(i, join8 ? end - 1 : end);
				i = end + Number(nl >= 0);
				if (!join8) return line;
			}
		}
		function newline(depth) {
			i++;
			for (const r of pending) {
				const expands = r.target.raw.replace(/\\\n/g, "") === r.target.value;
				const lines = [];
				for (; ; ) {
					let line = hereLine(expands);
					if (r.op === "<<-") line = line.replace(/^\t+/, "");
					if (line === r.target.value) break;
					requireSyntax(!context || !line.startsWith(r.target.value) || !line.includes(")"));
					lines.push(`${line}
`);
				}
				const text = lines.join("");
				const subs = expands ? reader(text, depth).word(depth, "body").subs : [];
				r.here = { text, expands, subs };
			}
			pending = [];
		}
		function substitution(depth, subs) {
			const kind = take("$(", "<(", ">("), from = i, outer = pending, enclosing = context;
			pending = [];
			context = { hasHeredoc: false };
			const inner = list(")", depth + 1);
			requireSyntax(!pending.length);
			pending = outer;
			context = enclosing;
			subs.push({ kind, text: s.slice(from, i - 1), list: inner });
			return kind + s.slice(from, i);
		}
		function expression(depth, close, forHeader = false, subs = []) {
			charge(8, depth);
			const start = i, parameter = close === "}";
			let separators = 0;
			if (parameter) requireSyntax(match(/[#!]?(?:[a-zA-Z_]\w*(?:\[[\w@*]+\])?|\d+|[@*#?$!-])/y) && (at("}") || match(/:?[+=?-]|##?|%%?|\/\/?|,,?|\^\^?|:|@[a-zA-Z](?=})/y)));
			while (!s.startsWith(close, i)) {
				if (match(parameter ? /[^$`\\'"#<>(){}\n]+/y : /[\w \t+*/%<>=?:!~^&|,-]+/y)) continue;
				if (match(/\$(?:[a-zA-Z_]\w*|\d|[@*#?$!-])/y)) continue;
				if (s.startsWith("${", i)) {
					i += 2;
					expression(depth + 1, "}", false, subs);
				} else if (s.startsWith("$(", i) && !at("$((")) substitution(depth, subs);
				else if (!parameter && at("(")) {
					i++;
					expression(depth + 1, ")", false, subs);
				} else if (forHeader && at(";")) {
					separators++;
					i++;
				} else if (!parameter && at("#") && /\d/.test(s[i - 1]) && /\d/.test(s[i + 1])) i++;
				else requireSyntax(false);
			}
			const raw = s.slice(start, i);
			requireSyntax(separators === (forHeader ? 2 : 0) && (parameter || !raw.includes("\n")));
			i += close.length;
			return { raw, value: raw, subs };
		}
		function word(depth, mode) {
			charge(8, depth);
			const body = mode === "body", start = i, subs = [];
			let elements;
			let value = "", quoted = false, braces = false;
			while (i < s.length) {
				i = joined(i);
				if (i === s.length) break;
				const literal = match(body ? /[^$`\\]+/y : quoted ? /[^"$`\\]+/y : /[^ \t\n$`\\'";&|()<>{}[\]]+/y);
				if (literal) {
					value += literal;
					continue;
				}
				const c = s[i], next = s[i + 1];
				const bare = !quoted && !body;
				if (bare && mode === "arrays" && at("(") && /^[a-zA-Z_]\w*\+?=$/.test(value)) {
					requireSyntax(value === s.slice(start, i));
					const queued = pending.length;
					elements = [];
					i++;
					skipLines(depth);
					while (!at(")")) {
						const element = word(depth + 1);
						const source2 = element.raw.replace(/\\\n/g, "");
						requireSyntax(!/^(?:[a-zA-Z_]\w*)?\[/.test(source2));
						requireSyntax(!context || !source2.includes("\\"));
						elements.push(element);
						for (const sub of element.subs) subs.push(sub);
						skipLines(depth);
					}
					i++;
					value = s.slice(start, i);
					requireSyntax(boundary(i) && (!queued || !value.includes("\n")));
					break;
				}
				if (bare && /[ \t\n;&|()<>]/.test(c) && !processAt(i)) break;
				if (c === "\\" && (bare || next && (body ? "\\$`\n" : '"\\$`\n').includes(next))) {
					requireSyntax(next !== void 0);
					if (next !== "\n") value += next;
					i += 2;
				} else if (bare && (c === "'" || at("$'"))) {
					const literalQuote = c === "'";
					if (!literalQuote) take("$'");
					const text = match(literalQuote ? /'[^']*'/y : /(?:[^'\\]|\\.)*'/y);
					requireSyntax(text);
					value += literalQuote ? text.slice(1, -1) : ansi(text.slice(0, -1));
				} else if (!body && c === '"') {
					quoted = !quoted;
					i++;
				} else if (c === "`") {
					const from = i++;
					let text = "";
					while (i < s.length && s[i] !== "`") {
						if (s[i] === "\\" && (/[\\$`]/.test(s[i + 1]) || quoted && s[i + 1] === '"')) i++;
						text += s[i++];
					}
					requireSyntax(s[i++] === "`" && !s.slice(from, i).includes("\\\n"));
					subs.push({ kind: c, text, list: reader(text, depth + 1).script() });
					value += s.slice(from, i);
				} else if (at("$$")) {
					requireSyntax(!quoted || !(at("$$(") || at("$${") || at("$$[")));
					value += take("$$");
				} else if (at("${") || at("$((")) {
					const from = i, before = subs.length, open = take("$((", "${");
					expression(depth + 1, open === "${" ? "}" : "))", false, subs);
					if (open === "$((") for (const sub of subs.slice(before)) requireSyntax(!/[()`\\']/.test(sub.text));
					value += s.slice(from, i);
				} else if (at("$(") || bare && processAt(i)) {
					requireSyntax(!at("<((") && !at(">(("));
					value += substitution(depth, subs);
				} else {
					requireSyntax(!at("$[") && !(bare && at('$"')));
					if (bare && (c === "{" || c === "}")) braces = true;
					value += s[i++];
				}
			}
			requireSyntax(!quoted && (body || start < i));
			const raw = s.slice(start, i);
			if (!body && mode !== "literal" && !elements && (braces || raw.includes("{"))) {
				const text = raw.replace(/\\\n/g, "");
				const prefix = mode === "prefix" || mode === "arrays";
				if (!prefix || !/^[a-zA-Z_]\w*(?:\[[\w@]+\])?\+?=/.test(text)) checkBraceWord(text, braces);
			}
			return { raw, value, subs, elements };
		}
		function testExpression(depth) {
			requireSyntax(!pending.length);
			const start = i, subs = [];
			const blank = () => requireSyntax(match(/[ \t]+/y));
			function operand(pattern = false) {
				requireSyntax(!at("#") && !at("]]"));
				const w = word(depth + 1, "literal");
				requireSyntax(!/\\|\]\]|[<>]\(/.test(w.raw));
				if (pattern) requireSyntax(/^(?:[\w.^:/+-]+\$?|\$\w+|'[^']*'|"[^"]*")$/.test(w.raw));
				for (const sub of w.subs) subs.push(sub);
				blank();
				return w;
			}
			const quotes = (text) => text.split("'").length - 1;
			const plain5 = (w) => quotes(w.raw) === w.subs.reduce((sum, sub) => sum + quotes(sub.text), 0);
			let level2 = 0;
			do {
				blank();
				while (keyword("!") || at("(")) {
					if (s[i++] === "(") requireSyntax(++level2 + depth <= 32);
					blank();
				}
				const unary = match(/-[abcdefghknoprstuvwxzGLNOSR][ \t]+/y);
				const left = operand();
				const op = !unary && match(/(?:==?|!=|=~|[<>]|-(?:eq|ne|lt|le|gt|ge|nt|ot|ef))[ \t]+/y);
				const right = op ? operand(/^[!=]/.test(op)) : void 0;
				if (/^-[vR]/.test(unary) || op && /^-(?:eq|ne|lt|le|gt|ge)/.test(op)) {
					requireSyntax(plain5(left) && (!right || plain5(right)));
				}
				while (at(")")) {
					i++;
					requireSyntax(level2-- > 0);
					blank();
				}
			} while (take("&&", "||"));
			const raw = s.slice(start, i);
			requireSyntax(!level2 && !raw.includes("\n") && takeKeyword("]]"));
			return { raw, value: raw, subs };
		}
		function command(depth) {
			charge(16, depth);
			const words = [], redirects = [];
			let beforeProgram = true;
			let group;
			const named = takeKeyword("function");
			if (named) space();
			const name = match(named ? /[a-zA-Z_][\w-]*/y : /[a-zA-Z_][\w-]*(?=[ \t]*\([ \t]*\))/y);
			if (name) {
				requireSyntax(boundary(i) && !/^(?:if|then|elif|else|fi|case|esac|for|select|while|until|do|done|in|function|time|coproc)$/.test(name));
				space();
				requireSyntax(match(/\([ \t]*\)/y) || named);
				skipLines(depth);
				const block = command(depth + 1);
				requireSyntax(block.group);
				return { words, redirects, definition: { name, body: block } };
			}
			requireSyntax(!named);
			if (at("((") || keyword("[[")) {
				const kind = take("((", "[[");
				group = { kind, list: [], expression: kind === "((" ? expression(depth + 1, "))") : testExpression(depth) };
			} else if (at("(") || keyword("{")) {
				const kind = s[i++];
				group = { kind, list: list(kind === "(" ? ")" : "}", depth + 1) };
			} else if (takeKeyword("case")) {
				space();
				const subject = word(depth, "literal");
				skipLines(depth);
				requireSyntax(takeKeyword("in"));
				const clauses = [];
				skipLines(depth);
				while (!keyword("esac")) {
					if (at("(")) {
						i++;
						space();
					}
					const patterns = [word(depth, "literal")];
					space();
					while (at("|")) {
						i++;
						space();
						patterns.push(word(depth, "literal"));
						space();
					}
					requireSyntax(take(")"));
					const commands = list("clause", depth + 1);
					const ending = take(";;&", ";;", ";&");
					clauses.push({ patterns, list: commands, ending });
					skipLines(depth);
					requireSyntax(ending || keyword("esac"));
				}
				take("esac");
				group = { kind: "case", expression: subject, clauses, list: [] };
			} else if (keyword("for") || keyword("select")) {
				const kind = take("for", "select");
				space();
				const arithmetic = kind === "for" && take("((") ? expression(depth + 1, "))", true) : void 0;
				const iteration = arithmetic ? [] : [word(depth)];
				requireSyntax(arithmetic || /^[a-zA-Z_]\w*$/.test(iteration[0].raw.replace(/\\\n/g, "")));
				space();
				const implicitArgs = !arithmetic && !keyword("in");
				if (!arithmetic && !implicitArgs) {
					take("in");
					space();
					while (i < s.length && !at(";") && !at("\n")) {
						iteration.push(word(depth));
						space();
					}
				}
				requireSyntax(take(";") || at("\n"));
				skipLines(depth);
				requireSyntax(takeKeyword("do"));
				group = { kind, implicitArgs, iteration: arithmetic ? void 0 : iteration, expression: arithmetic, list: list("done", depth + 1) };
			} else if (takeKeyword("if")) {
				const condition = list("then", depth + 1);
				const branches = [];
				group = { kind: "if", condition, list: list("branch", depth + 1), branches };
				while (takeKeyword("elif")) {
					const test = list("then", depth + 1);
					branches.push({ condition: test, list: list("branch", depth + 1) });
				}
				if (takeKeyword("else")) branches.push({ list: list("fi", depth + 1) });
				else take("fi");
			} else if (keyword("while") || keyword("until")) {
				const kind = take("while", "until");
				const condition = list("do", depth + 1);
				group = { kind, condition, list: list("done", depth + 1) };
			} else {
				requireSyntax(!reserved.some(keyword));
			}
			for (; ; ) {
				space();
				const fd = descriptor();
				const op = processAt(i) ? "" : take("&>>", "&>", "<<<", "<<-", "<<", "<&", ">&", "<>", ">>", ">|", "<", ">");
				if (op) {
					space();
					if ((op === ">&" || op === "<&") && at("-")) requireSyntax(boundary(i + 1));
					const target = word(depth, op.startsWith("<<") ? "literal" : void 0);
					if (at("<") || at(">")) {
						const raw = target.raw.replace(/\\\n/g, "");
						requireSyntax(!/^\{[a-zA-Z_]\w*(?:\[[\s\S]*\])?\}$/.test(raw));
						requireSyntax(op === ">&" || op === "<&" || !/^\d+$/.test(raw));
					}
					const r = { afterWords: words.length, fd: fd || void 0, op, target };
					redirects.push(r);
					if (op === "<<" || op === "<<-") {
						requireSyntax(!target.subs.length && /^(?:[^'"$`\\\n]+|\\\w+|'[^'$\n]*'|"[^"$`\\\n]*")$/.test(target.raw.replace(/\\\n/g, "")));
						if (context) context.hasHeredoc = true;
						pending.push(r);
					}
				} else if (i >= s.length || /[\n;&|()]/.test(s[i])) break;
				else {
					requireSyntax(!group);
					if (!words.length && redirects.length) requireSyntax(!reserved.some(keyword));
					const w = word(depth, beforeProgram ? redirects.length ? "prefix" : "arrays" : void 0);
					const token = w.raw.replace(/\\\n/g, "");
					if (/^[a-zA-Z_]\w*\[/.test(token)) {
						const assignment = /^[a-zA-Z_]\w*\[[\w@]+\]\+?=/.test(w.raw);
						requireSyntax(assignment || !beforeProgram && /^[a-zA-Z_]\w*\[[\w!^,.*+:-]*\]/.test(w.raw));
					} else if (beforeProgram) beforeProgram = /^[a-zA-Z_]\w*\+?=/.test(token);
					words.push(w);
				}
			}
			requireSyntax(group || words.length || redirects.length);
			return { words, group, redirects };
		}
		function skipLines(depth) {
			space();
			while (at("\n")) {
				newline(depth);
				space();
			}
		}
		function list(close, depth) {
			charge(8, depth);
			const result = [];
			let needsCommand = false;
			for (; ; ) {
				skipLines(depth);
				const clause = close === "clause", branch = close === "branch";
				if (clause && (at(";;") || at(";&") || keyword("esac")) || branch && ["elif", "else", "fi"].some(keyword)) {
					requireSyntax(!needsCommand && (clause || result.length));
					return result;
				}
				const closed = !close ? i === s.length : close === ")" ? at(")") : !clause && !branch && keyword(close);
				if (closed) {
					requireSyntax(!needsCommand && (!close || result.length));
					take(close);
					return result;
				}
				const prefixes = [];
				while (keyword("!") || keyword("time")) {
					charge(8, depth);
					const prefix = take("!", "time");
					prefixes.push(prefix);
					space();
					if (prefix === "time" && keyword("-p")) {
						prefixes.push(take("-p"));
						space();
					}
					if (prefix === "time" && keyword("--")) {
						prefixes.push(take("--"));
						space();
					}
				}
				const commands = [command(depth)], pipes = [];
				while (at("|") && !at("||")) {
					pipes.push(take("|&", "|"));
					skipLines(depth);
					commands.push(command(depth));
				}
				const clauseEnd = clause && (at(";;") || at(";&"));
				const separator = clauseEnd ? "" : take("&&", "||", ";", "&");
				if (separator === ";") requireSyntax(!at("&") && !context?.hasHeredoc);
				needsCommand = separator.length === 2;
				requireSyntax(clauseEnd || separator || at("\n") || i === s.length || close === ")" && at(")"));
				result.push({ commands, prefixes, pipes, separator: separator || (at("\n") ? "\n" : "") });
			}
		}
		function script() {
			const result = list("", level);
			requireSyntax(!pending.length);
			return result;
		}
		return { word, script };
	}
	try {
		requireSyntax(source.length <= 131072 && !source.includes("\0"));
		return { kind: "ok", list: reader(source, 0).script() };
	} catch {
		return { kind: "unreadable" };
	}
}

// src/lib/shell-runs.ts
var SHELLS2 = /* @__PURE__ */ new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);
var MAX_DEPTH2 = 5;
var LIMITS = { work: 1048576, runs: 1e4, deadline: 300, now: () => performance.now() };
var ARG_COST = 64;
var XARGS_VALUED2 = { short: "IJRSLnPdEsa", long: ["arg-file", "delimiter", "max-args", "max-chars", "max-procs", "process-slot-var"] };
var SU_VALUED = { short: "cgGsuw", long: ["command", "session-command", "group", "supp-group", "shell", "user", "whitelist-environment"] };
var UNKNOWN = "$_";
var Stop = class extends Error {
};
var plain2 = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
var textOf = ({ text, feed }) => feed ?? [plain2(text)];
function isStdin(path2) {
	const name = path2.replace(/\/(?:\.?\/)+/g, "/");
	return name === "-" || name === "/dev/stdin" || /^(?:\/dev|\/proc\/(?:self|thread-self))\/fd\/0$/.test(name);
}
var toStdout = ({ fd, op }) => op[0] === ">" && (fd === void 0 || Number(fd) === 1) || op[0] === "&";
var toStdin = ({ fd, op }) => op[0] === "<" && (fd === void 0 || Number(fd) === 0);
function walkRuns(command, sink, limits = LIMITS) {
	const spent = { work: 0, runs: 0, complete: true };
	const end = limits.now() + limits.deadline;
	const charge = (cost) => {
		spent.work += cost;
		if (spent.work > limits.work || limits.now() > end) throw new Stop();
	};
	function unquoted(word) {
		if (!word.value.includes("$")) return word.value;
		charge(word.raw.length);
		const read = readCommand(word.raw);
		const same = read?.length === 1 && read[0].words.length === 1 && plain2(read[0].words[0]) === word.value;
		return same ? read[0].words[0] : word.value;
	}
	function join8(feeds) {
		const out = [];
		for (const feed of feeds) {
			charge(feed.length + 1);
			for (const text of feed) out.push(text);
		}
		return out;
	}
	function expanded(arg) {
		const texts = textOf(arg);
		if (texts.length === 0) return UNKNOWN;
		for (const text of texts) charge(text.length + 1);
		return texts.join("\n");
	}
	function script(text, at) {
		if (at.depth > MAX_DEPTH2) {
			spent.complete = false;
			sink.limit();
			return [];
		}
		charge(text.length + 1);
		const tree = readTree(text);
		if (tree.kind === "ok") return list(tree.list, at);
		charge(text.length);
		sink.unreadable(text);
		return [];
	}
	const nested = (texts, at) => join8(texts.map((text) => script(text, { ...at, depth: at.depth + 1 })));
	function subshell(body) {
		sink.enter();
		const out = body();
		sink.leave();
		return out;
	}
	function list(pipelines, at) {
		const out = [];
		let stdin = at.stdin;
		for (const { commands } of pipelines) {
			const only = commands[0];
			if (commands.length === 1 && only.words.length === 1 && only.words[0].value === "exec") stdin = input(only.redirects, stdin, at);
			let feed = stdin;
			for (const item of commands) {
				const run = () => one(item, { ...at, stdin: feed });
				feed = commands.length > 1 ? subshell(run) : run();
			}
			out.push(feed);
		}
		return join8(out);
	}
	function substitutions(word, at) {
		let whole;
		for (const sub of word.subs) {
			const out = subshell(() => list(sub.list, at));
			const bare = sub.kind === "`" ? word.value.length > 1 && word.value.startsWith("`") && word.value.endsWith("`") : word.value === `${sub.kind}${sub.text})`;
			if (bare && word.subs.length === 1) whole = out;
		}
		return whole;
	}
	function input(redirects, inherited, at) {
		let stdin = inherited;
		for (const redirect of redirects) {
			const { op, target, here } = redirect;
			if (here) for (const sub of here.subs) subshell(() => list(sub.list, at));
			const feed = here ? void 0 : substitutions(target, at);
			if (!toStdin(redirect)) continue;
			if (here) stdin = [here.expands ? here.text.replace(/\\([$`\\])/g, "$1") : here.text];
			else if (op === "<<<") stdin = feed ?? [plain2(unquoted(target))];
			else if (!isStdin(target.value) && target.value !== "0") stdin = feed ?? [];
		}
		return stdin;
	}
	function one(item, at) {
		const { words, redirects, definition, group } = item;
		charge(words.length + 1);
		if (definition) return subshell(() => one(definition.body, at));
		const args = words.map((word) => ({ text: unquoted(word), feed: substitutions(word, at) }));
		const stdin = input(redirects, at.stdin, at);
		const files = redirects.filter(toStdout).map(({ target }) => unquoted(target));
		const inner = { ...at, stdin };
		const out = group ? compound(group, inner) : program(args, files, inner);
		if (group && files.length > 0) program([], files, at);
		return files.length > 0 ? [] : out;
	}
	function compound(group, at) {
		if (group.expression) substitutions(group.expression, at);
		for (const word of group.iteration ?? []) substitutions(word, at);
		if (group.kind === "(") return subshell(() => list(group.list, at));
		const out = [list(group.condition ?? [], at), list(group.list, at)];
		for (const branch of group.branches ?? []) out.push(list(branch.condition ?? [], at), list(branch.list, at));
		for (const clause of group.clauses ?? []) {
			for (const pattern of clause.patterns) substitutions(pattern, at);
			out.push(list(clause.list, at));
		}
		return join8(out);
	}
	function program(words, writes, at) {
		charge(words.length + 1);
		const { program: name, args: texts } = programOf(words.map((word) => word.text));
		const args = words.slice(words.length - texts.length);
		if (++spent.runs > limits.runs) throw new Stop();
		charge((texts.length + writes.length) * ARG_COST);
		sink.run({ program: name, args: texts, writes }, charge);
		if (SHELLS2.has(name)) return shell(args, at);
		switch (name) {
			case "eval":
				return nested([args.map(expanded).join(" ")], at);
			case "source":
			case ".":
				return args.length > 0 ? nested(isStdin(texts[0]) ? at.stdin : args[0].feed ?? [], at) : [];
			case "su":
			case "runuser":
				return su(args, at);
			case "xargs":
				return xargs(args, at);
			case "find":
				return find(args, at);
			case "echo":
				return echo(args);
			case "printf":
				return printf(args);
			case "cat":
				return cat(args, at);
			case "tee":
				return at.stdin;
			default:
				return [];
		}
	}
	function shell(args, at) {
		const texts = args.map((arg2) => arg2.text);
		const { command: inline, scriptFile, operand } = shellProgram(texts);
		const options = texts.slice(0, operand < 0 ? void 0 : operand);
		if (options.some((text) => /^-[a-zA-Z]*n/.test(text)) && !options.some((text) => /^-[a-zA-Z]*i/.test(text))) return [];
		const arg = args[operand];
		let scripts = at.stdin;
		if (inline !== null) scripts = arg.feed ?? [plain2(inline)];
		else if (scriptFile && !isStdin(arg.text)) scripts = arg.feed ?? [];
		return subshell(() => nested(scripts, inline === null ? { ...at, stdin: [] } : at));
	}
	function splitOptions(args, valued, permute) {
		const values = /* @__PURE__ */ new Map();
		const rest = [];
		let i = 0;
		for (; i < args.length; i++) {
			const { text } = args[i];
			if (text === "--") {
				i++;
				break;
			}
			if (text === "-" || text[0] !== "-") {
				if (!permute) break;
				rest.push(args[i]);
				continue;
			}
			const long = /^--([^=]+)(=?)([\s\S]*)/.exec(text);
			const at = long ? 0 : [...text].findIndex((letter, k) => k > 0 && valued.short.includes(letter));
			const name = long ? long[1] : text[at] ?? "";
			const value = long ? long[3] : text.slice(at + 1);
			if (long?.[2] || !long && at > 0 && value) values.set(name, { text: value });
			else if ((long ? valued.long.includes(name) : at > 0) && args[i + 1]) values.set(name, args[++i]);
		}
		return { values, rest: [...rest, ...args.slice(i)] };
	}
	function su(args, at) {
		const direct = splitOptions(args, SU_VALUED, false);
		if (direct.values.has("u") || direct.values.has("user")) return program(direct.rest, [], at);
		const { values, rest } = splitOptions(args, SU_VALUED, true);
		const inline = values.get("c") ?? values.get("command") ?? values.get("session-command");
		if (inline) return subshell(() => nested(textOf(inline), at));
		return shell(rest.slice(rest[0]?.text === "-" ? 2 : 1), at);
	}
	function xargs(args, at) {
		const { values, rest } = splitOptions(args, XARGS_VALUED2, false);
		const token = values.get("I") ?? values.get("J") ?? values.get("replace");
		return child(rest, token?.text ?? "{}", { ...at, stdin: [] });
	}
	function find(args, at) {
		const out = [];
		for (let i = 0; i < args.length; i++) {
			const action = /^-(?:exec|ok)(dir)?$/.exec(args[i].text);
			if (!action) continue;
			const start = i + 1;
			while (++i < args.length && args[i].text !== ";" && !(args[i].text === "+" && args[i - 1].text === "{}")) ;
			const run = () => child(args.slice(start, i), "{}", at);
			out.push(
				subshell(() => {
					if (action[1]) program([{ text: "cd" }, { text: UNKNOWN }], [], at);
					return run();
				})
			);
		}
		return join8(out);
	}
	function child(words, token, at) {
		if (words.length === 0) return [];
		const filled = words.map((word, i) => {
			if (i === 0 || !token) return word;
			charge(word.text.length);
			if (!word.text.includes(token)) return word;
			return { text: word.text.replaceAll(token, () => UNKNOWN) };
		});
		return program(filled, [], at);
	}
	function echo(args) {
		const from = args.findIndex((arg) => !/^-[neE]+$/.test(arg.text));
		if (from < 0) return [];
		return [args.slice(from).map(expanded).join(" ").replaceAll("\\n", "\n")];
	}
	function printf(args) {
		const [format, ...values] = (args[0]?.text === "--" ? args.slice(1) : args).map(expanded);
		if (format === void 0) return [];
		const lines = [];
		let next = 0;
		do {
			const before = next;
			const line = format.replace(/%(%|[-+ #0-9.*]*[a-zA-Z])/g, (_, kind) => kind === "%" ? "%" : values[next++] ?? "");
			charge(line.length + 1);
			lines.push(line);
			if (next === before) break;
		} while (next < values.length);
		return [lines.join("").replaceAll("\\n", "\n")];
	}
	function cat(args, at) {
		const files = args.filter((arg) => arg.text === "-" || !arg.text.startsWith("-"));
		return files.length === 0 ? at.stdin : join8(files.map((file) => isStdin(file.text) ? at.stdin : file.feed ?? []));
	}
	try {
		script(command, { stdin: [], depth: 0 });
	} catch (error) {
		if (!(error instanceof Stop)) throw error;
		spent.complete = false;
		sink.limit();
	}
	return spent;
}

// src/pretool/destructive-guard.ts
var PROD_ENV = /(?:^|\/)(?:\.env(?:\.[\w-]+)*\.(?:prod|production)(?:\.local)?|(?:prod|production)\.env)$/i;
var plain3 = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
var deny = (what) => ({
	decision: "deny",
	reason: `${what}. It has no undo. If you mean it, run it yourself in a terminal.`
});
var TOO_LONG = {
	decision: "ask",
	reason: "This command is too long or too nested for the delete check to read to the end. Check what it runs before you allow it."
};
var askEdit = (path2) => ({ decision: "ask", reason: `This changes a production env file: ${path2}` });
var isRecursive = (arg) => arg === "--recursive" || /^-[a-zA-Z]*[rR]/.test(arg);
var isProdEnv = (path2) => PROD_ENV.test(path2);
var remove = {
	named: (args) => args.some((a) => isRecursive(a) || isProdEnv(a)),
	judge(args, operands, scope) {
		const prod = operands.find(isProdEnv);
		if (prod) return deny(`Removing a production env file: ${prod}`);
		if (!args.some(isRecursive)) return null;
		let tooLong = false;
		for (const word of operands) {
			const target = resolveTarget(word, scope.cwd);
			if (target !== null && !isDisposableOrInside(target, scope.roots, scope.probe)) {
				return deny(`Recursive delete outside the worktree: ${target}`);
			}
			tooLong ||= (target?.length ?? 0) > 4096 || target === null && scope.lost === true && !/^[/~$]/.test(word);
		}
		return tooLong ? TOO_LONG : null;
	}
};
var destroy = (program) => ({
	named: (args) => args.some((a) => a === "destroy" || a === "-destroy"),
	judge: (args, operands) => operands.includes("destroy") || operands.includes("apply") && args.includes("-destroy") ? deny(`${program} destroy`) : null
});
var writer = (files) => ({
	named: (args) => args.some(isProdEnv),
	judge(args, operands) {
		const prod = files(args, operands).find(isProdEnv);
		return prod ? askEdit(prod) : null;
	}
});
var RULES = /* @__PURE__ */ new Map([
	["rm", remove],
	["unlink", remove],
	["terraform", destroy("terraform")],
	["tofu", destroy("tofu")],
	["terragrunt", destroy("terragrunt")],
	[
		"op",
		{
			named: (args) => args.includes("delete"),
			judge(_args, operands) {
				const at = operands.indexOf("delete");
				return at > 0 && ["item", "document", "vault"].includes(operands[at - 1]) ? deny(`op ${operands[at - 1]} delete`) : null;
			}
		}
	],
	[
		"vercel",
		{
			named: (args) => args.includes("env") && args.includes("production"),
			judge(_args, operands) {
				const edits = operands[0] === "env" && ["add", "rm", "remove", "update"].includes(operands[1] ?? "");
				return edits && operands.includes("production") ? { decision: "ask", reason: "This changes a Vercel production variable." } : null;
			}
		}
	],
	["tee", writer((_args, operands) => operands)],
	["truncate", writer((_args, operands) => operands)],
	["sed", writer((args, operands) => args.some((a) => a.startsWith("-i") || a === "--in-place") ? operands : [])],
	["cp", writer((_args, operands) => operands.slice(-1))],
	["mv", writer((_args, operands) => operands)]
]);
function judgeRun({ program, args, writes }, scope) {
	const operands = args.filter((a) => !a.startsWith("-"));
	if (program === "cd") {
		scope.cwd = operands.length === 1 ? resolveTarget(operands[0], scope.cwd) : null;
		if (scope.cwd !== null) scope.lost = false;
		return null;
	}
	const verdict = RULES.get(program)?.judge(args, operands, scope);
	if (verdict) return verdict;
	const written = writes.find(isProdEnv);
	return written ? askEdit(written) : null;
}
function judgeSegment(seg, scope, depth) {
	const { program, args } = programOf(seg.words);
	if (program === "eval" && depth < 2) {
		return args.length > 0 ? judgeCommand(args.join(" "), { ...scope }, depth + 1) : null;
	}
	if (SHELLS2.has(program) && depth < 2) {
		const script = shellProgram(args).command;
		const nested = script !== null ? judgeCommand(script, { ...scope }, depth + 1) : null;
		if (nested?.decision === "deny") return nested;
		const written = seg.writes.find((a) => PROD_ENV.test(a));
		return written ? askEdit(written) : nested;
	}
	return judgeRun({ program, args, writes: seg.writes }, scope);
}
var CATASTROPHIC_RM = /\brm\s+(?:-[a-zA-Z]*\s+|--recursive\s+|--force\s+)*(?:--\s+)?(?:\/|~|\$HOME|\$\{HOME\})\/?\*?(?=\s|$|;|&|\|)/;
function judgeCommand(command, scope, depth = 0) {
	const segments2 = readCommand(command);
	if (segments2 === null) {
		const recursive = /\brm\s+(?:\S+\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=\s)/.test(command);
		return recursive && CATASTROPHIC_RM.test(command) ? deny("Recursive delete of the root or home directory") : null;
	}
	let asked = null;
	for (const seg of segments2) {
		const verdict = judgeSegment(seg, scope, depth);
		if (verdict?.decision === "deny") return verdict;
		asked ??= verdict;
		const shell = programOf(seg.words);
		if (depth < 2 && SHELLS2.has(shell.program) && readsScriptFromStdin(shell.args)) {
			for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(plain3)]) {
				const inner = judgeCommand(text, { ...scope }, depth + 1);
				if (inner?.decision === "deny") return inner;
				asked ??= inner;
			}
		}
	}
	return asked;
}
function namedIn(text) {
	const joined = text.replace(/\\\n/g, "");
	for (const bare of [joined.replace(/['"\\]/g, ""), joined.replace(/\\[a-zA-Z]/g, " ").replace(/['"\\]/g, "")]) {
		for (const line of bare.split(/[\n;&|]/)) {
			const words = line.split(/[\s()<>{}`,=$]+/);
			const programs = words.map((word) => word.slice(word.lastIndexOf("/") + 1));
			for (const [program, rule] of RULES) {
				const at = programs.indexOf(program);
				if (at >= 0 && rule.named(words.slice(at + 1))) return program;
			}
		}
	}
	return null;
}
var ARG_COST_OF_A_CALL = 64;
function judgeRuns(command, scope) {
	let denied = null;
	let asked = null;
	const note = (verdict) => {
		if (verdict?.decision === "deny") denied ??= verdict;
		else asked ??= verdict;
	};
	const outer = [];
	let charge = () => {
	};
	const walked = { ...scope, probe: { cache: scope.probe.cache, step: () => charge(ARG_COST_OF_A_CALL) } };
	walkRuns(command, {
		run(run, chargeRun) {
			charge = chargeRun;
			note(judgeRun(run, walked));
			if ((walked.cwd?.length ?? 0) > 4096) {
				walked.cwd = null;
				walked.lost = true;
			}
		},
		unreadable(text) {
			const program = namedIn(text);
			if (program !== null) note({ decision: "ask", reason: `This command could not be read in full and it names ${program}. Check what it runs before you allow it.` });
		},
		limit: () => note(TOO_LONG),
		enter: () => outer.push({ cwd: walked.cwd, lost: walked.lost }),
		leave() {
			Object.assign(walked, outer.pop() ?? { cwd: null, lost: false });
		}
	});
	return denied ?? asked;
}
function destructiveGuard(input, ctx = NOOP_CTX) {
	let verdict = null;
	if (input.tool_name === "Bash") {
		const cwd = input.cwd || input.project_dir || ctx.projectDir;
		const launch = process.env.CLAUDE_PROJECT_DIR || input.project_dir || cwd;
		const roots = deleteRoots(launch, cwd, input.added_dirs ?? []);
		const command = input.tool_input.command || "";
		const probe = pathProbe();
		verdict = judgeCommand(command, { cwd, roots, probe });
		if (verdict?.decision !== "deny") {
			const read = judgeRuns(command, { cwd, roots, probe });
			if (read?.decision === "deny" || verdict === null) verdict = read;
		}
	} else if (input.tool_name === "Write" || input.tool_name === "Edit") {
		const path2 = input.tool_input.file_path || "";
		if (PROD_ENV.test(path2)) verdict = askEdit(path2);
	}
	if (!verdict) return outputSilentSuccess();
	ctx.log("destructive-guard", `${verdict.decision}: ${verdict.reason}`);
	return verdict.decision === "deny" ? outputDeny(verdict.reason) : outputAsk(verdict.reason);
}

// src/pretool/secret-guard.ts
import { extname } from "node:path";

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
		re: /(?<=(?:aws[_-]?secret[_-]?access[_-]?key|secret[_-]?access[_-]?key)[\s:="',]{1,80})[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi
	}
];

// src/lib/write-secret-patterns.ts
var WRITE_SECRET_PATTERNS = [
	{ name: "OpenAI API Key", regex: /sk-[A-Za-z0-9]{20,}/ },
	{ name: "Anthropic API Key", regex: /sk-ant-[A-Za-z0-9_-]{20,}/ },
	{ name: "GitHub PAT (classic)", regex: /ghp_[A-Za-z0-9]{36,}/ },
	{ name: "GitHub PAT (fine-grained)", regex: /github_pat_[A-Za-z0-9_]{30,}/ },
	{ name: "AWS Access Key", regex: /(?:AKIA|ASIA)[A-Z0-9]{16}/ },
	{ name: "GCP API Key", regex: /AIza[A-Za-z0-9_-]{35}/ },
	{ name: "Stripe Secret Key", regex: /sk_live_[A-Za-z0-9]{24,}/ },
	{ name: "Stripe Publishable Key", regex: /pk_live_[A-Za-z0-9]{24,}/ },
	{ name: "Twilio API Key", regex: /SK[0-9a-f]{32}/ },
	{ name: "SendGrid API Key", regex: /SG\.[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{22,}/ },
	{ name: "Slack Token", regex: /xox[bpras]-[A-Za-z0-9-]{10,}/ },
	{ name: "Tavily API Key", regex: /tvly-[A-Za-z0-9]{20,}/ },
	{ name: "Mem0 API Key", regex: /m0-[A-Za-z0-9]{20,}/ },
	{ name: "JWT Token", regex: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ }
];

// src/pretool/secret-guard.ts
var ASSIGNMENT2 = /(?:api_key|secret_key|api_secret|access_token|auth_token|private_key)\s*[=:]\s*["'][A-Za-z0-9_\-/.+]{16,}["']/i;
var SECRET_VAR = /(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|(?:^|_)KEY$)/;
var SKIPPED = /(?:^|\/)(?:fixtures|__tests__|test-data|testdata)\//i;
var PEM_HEADER = /-{5}BEGIN\s{1,8}(?:(?:RSA|DSA|EC|OPENSSH|PGP)\s{1,8})?PRIVATE KEY-{5}/;
var DOCS = /* @__PURE__ */ new Set([".md", ".txt", ".rst", ".adoc"]);
var knownKey = (text) => WRITE_SECRET_PATTERNS.find((p) => p.regex.test(text))?.name ?? SECRET_PATTERNS.find((p) => new RegExp(p.re.source, p.re.flags.replace("g", "")).test(text))?.name ?? null;
var PRINTERS = /* @__PURE__ */ new Set(["cat", "tee", "base64", "xxd", "od", "hexdump", "rev", "tac"]);
var SHELLS3 = /* @__PURE__ */ new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);
var plain4 = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
var SCREEN = /* @__PURE__ */ new Set(["/dev/stderr", "/dev/stdout", "/dev/tty", "/dev/fd/1", "/dev/fd/2"]);
var hidden = (writes) => writes.some((w) => !SCREEN.has(w));
var variablesIn = (word) => [...word.matchAll(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g)].map((m) => m[1] ?? m[2]);
function judgeCommand2(command, depth = 0) {
	const segments2 = readCommand(command);
	if (segments2 === null) return null;
	for (const [at, seg] of segments2.entries()) {
		const { program, args } = programOf(seg.words);
		const prints = program === "echo" || program === "printf";
		if (prints) {
			const key2 = knownKey(args.join(" "));
			if (key2) return `A literal ${key2} is being echoed`;
		}
		const next = segments2[at + 1];
		const intoPrinter = seg.piped && next !== void 0 && PRINTERS.has(programOf(next.words).program) && !next.piped && !hidden(next.writes);
		if (seg.piped && !intoPrinter || hidden(seg.writes)) continue;
		if (depth < 2 && SHELLS3.has(program) && readsScriptFromStdin(args)) {
			for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(plain4)]) {
				const found = judgeCommand2(text, depth + 1);
				if (found) return found;
			}
		}
		const herePrinted = PRINTERS.has(program) ? seg.hereStrings : [];
		const hereExpanded = PRINTERS.has(program) ? seg.heredocBodies.filter((_, i) => seg.heredocExpands[i]).map((body) => body.replaceAll("\\$", LITERAL_DOLLAR)) : [];
		const printed = prints ? args.flatMap(variablesIn) : program === "printenv" ? args : [...herePrinted, ...hereExpanded].flatMap(variablesIn);
		const name = printed.find((v) => SECRET_VAR.test(v));
		if (name) return `This prints the secret variable ${name} into the conversation`;
	}
	return null;
}
function secretGuard(input, ctx = NOOP_CTX) {
	const tool = input.tool_name;
	if (tool === "Bash") {
		const found = judgeCommand2(input.tool_input.command || "");
		if (!found) return outputSilentSuccess();
		ctx.log("secret-guard", `deny: ${found}`);
		return outputDeny(`${found}. Check it exists with \`test -n "$NAME"\` instead.`);
	}
	const path2 = input.tool_input.file_path || "";
	const content = (tool === "Write" ? input.tool_input.content : tool === "Edit" ? input.tool_input.new_string : "") || "";
	if (!content || !path2 || DOCS.has(extname(path2).toLowerCase()) || SKIPPED.test(path2)) return outputSilentSuccess();
	const key2 = knownKey(content) ?? (PEM_HEADER.test(content) ? "private key block" : ASSIGNMENT2.test(content) ? "secret assignment" : null);
	if (!key2) return outputSilentSuccess();
	ctx.log("secret-guard", `deny: ${key2} in ${path2}`);
	return outputDeny(`Secret detected in file content (${key2}): ${path2}. Use an environment variable or a secret manager.`);
}

// src/pretool/bash/network-egress-guard.ts
import { posix } from "node:path";

// src/lib/normalize-command.ts
function expandHexEscapes(cmd) {
	return cmd.replace(
		/\\x([0-9a-fA-F]{2})/g,
		(_match, hex) => String.fromCharCode(parseInt(hex, 16))
	);
}
function expandOctalEscapes(cmd) {
	return cmd.replace(
		/\\([0-7]{3})/g,
		(_match, oct) => String.fromCharCode(parseInt(oct, 8))
	);
}
function stripBackslashEscapes(cmd) {
	return cmd.replace(/\\([^\s])/g, "$1");
}
function stripQuotes(cmd) {
	let result = cmd;
	result = result.replace(/"([^"]*)"/g, "$1");
	result = result.replace(/'([^']*)'/g, "$1");
	return result;
}
function normalizeSingle(cmd) {
	return stripQuotes(normalizeSingleKeepQuotes(cmd));
}
function normalizeSingleKeepQuotes(cmd) {
	let result = cmd;
	result = expandHexEscapes(result);
	result = expandOctalEscapes(result);
	result = stripBackslashEscapes(result);
	result = result.replace(/\\\r?\n/g, "");
	result = result.replace(/\n/g, " ");
	result = result.replace(/\s+/g, " ");
	return result.trim();
}
function blankQuotedHeredocBodies(cmd) {
	return cmd.replace(
		/(<<-?\s*(['"])([A-Za-z_][A-Za-z0-9_]{0,63})\2)([\s\S]{0,20000}?)(^[ \t]*\3[ \t]*$)/gm,
		(_m, open, _q, _delim, _body, close) => `${open}
${close}`
	);
}

// src/pretool/bash/network-egress-guard.ts
var HOOK_NAME2 = "network-egress-guard";
var DENY_REGEX = [
	// interpreter reading a process-substitution network fetch: bash <(curl ...)
	{
		re: /\b(?:ba|z|k|da)?sh\s+<\(\s*(?:curl|wget|fetch)\b/i,
		label: "shell <(curl ...): executes fetched remote content"
	},
	{
		re: /\b(?:source|\.)\s+<\(\s*(?:curl|wget|fetch)\b/i,
		label: "source <(curl ...): sources fetched remote content"
	},
	{
		re: /\b(?:python[0-9.]*|node|ruby|perl|php)\s+<\(\s*(?:curl|wget|fetch)\b/i,
		label: "interpreter <(curl ...): runs fetched remote content"
	},
	// eval of a command substitution that fetches: eval $(curl ...) / eval `curl ...`
	{
		re: /\beval\b[^\n]{0,60}?(?:\$\(|`)\s*(?:curl|wget|fetch)\b/i,
		label: "eval $(curl ...): evaluates fetched remote content"
	},
	// netcat reverse shell: nc -e /bin/sh host port
	{
		re: /\b(?:nc|ncat|netcat)\b[^\n]*\s-e\b/i,
		label: "nc -e: netcat command-exec (reverse shell)"
	},
	// Plain pipe-to-shell (#4220 HR-5). The retired dangerous-command-blocker
	// used to own these; without them an allowlisted `curl ... | sh` runs with no
	// deny (measured #3877 / CC 2.1.263).
	// Fetcher is curl/wget, or fetch as its own command word (not `git fetch`).
	// Optional path prefix ([\w./-]*/) covers `/bin/sh`, `/usr/bin/bash`, etc.
	{
		re: /(?:\bcurl\b|\bwget\b|(?<!\bgit\s)\bfetch\b)[^\n]{0,200}\|\s*(?:[\w./-]*\/)?(?:ba|z|k|da)?sh\b/i,
		label: "curl|sh: pipes fetched content to a shell"
	},
	{
		re: /(?:\bcurl\b|\bwget\b|(?<!\bgit\s)\bfetch\b)[^\n]{0,200}\|\s*base64\b(?:\s+-[A-Za-z]*)?[^\n]{0,80}\|\s*(?:[\w./-]*\/)?(?:ba|z|k|da)?sh\b/i,
		label: "curl|base64|sh: pipes decoded remote content to a shell"
	}
	// curl|interpreter stdin-program shapes use pipeToInterpreterStdinProgram()
	// below (not a single regex): bare/sudo/env, lone `-`, `/dev/stdin`, and
	// option-only / value-taking flags must DENY; per-interpreter code flags
	// or a real script path must ALLOW.
];
var FETCHER_RE = /(?:\bcurl\b|\bwget\b|(?<!\bgit\s)\bfetch\b)/i;
var INTERPRETER_NAME_RE = /^(?:[\w./-]*\/)?(?:python[0-9.]*|node|ruby|perl|php)$/i;
var CODE_FLAGS = {
	python: /* @__PURE__ */ new Set(["-c", "-m"]),
	node: /* @__PURE__ */ new Set(["-e", "-p", "--eval", "--print"]),
	ruby: /* @__PURE__ */ new Set(["-e"]),
	perl: /* @__PURE__ */ new Set(["-e", "-E"]),
	php: /* @__PURE__ */ new Set(["-r"])
};
var VALUE_OPTS = {
	python: /* @__PURE__ */ new Set(["-W", "-X", "-Q"]),
	node: /* @__PURE__ */ new Set([
		"-r",
		"--require",
		"--import",
		"--loader",
		"--experimental-loader",
		"-C",
		"--conditions",
		"--env-file"
	]),
	ruby: /* @__PURE__ */ new Set(["-r", "-I", "-C", "-E", "--encoding"]),
	perl: /* @__PURE__ */ new Set(["-M", "-I"]),
	// php -f is a boolean below: the following token is the script path (ALLOW).
	// -c here is php.ini, not code.
	php: /* @__PURE__ */ new Set(["-d", "-c", "-z"])
};
var BOOLEAN_FLAGS = {
	python: /* @__PURE__ */ new Set([
		"-u",
		"-E",
		"-I",
		"-O",
		"-OO",
		"-B",
		"-S",
		"-s",
		"-v",
		"-V",
		"-h",
		"-q",
		"-R",
		"--help",
		"--version"
	]),
	node: /* @__PURE__ */ new Set([
		"-h",
		"-c",
		"--check",
		"--help",
		"--version",
		"--jitless",
		"--no-warnings",
		"--trace-warnings",
		"--inspect",
		"--inspect-brk",
		// Benign experimental boolean (LAND over-block nit); unknown opts still DENY.
		"--experimental-vm-modules"
	]),
	ruby: /* @__PURE__ */ new Set([
		"-h",
		"--help",
		"--version",
		"-v",
		"-w",
		"-W",
		"-W0",
		"-W1",
		"-W2",
		"-d",
		"-n",
		"-p",
		"-l",
		"-a",
		"-s",
		"-S",
		"-y",
		// -x may take an attached directory (`-x/tmp`) but never a separate argv token.
		"-x"
	]),
	// -n/-p/-a/-l/-w so clusters like `-ne` stay ALLOW when `-e` is a code flag.
	perl: /* @__PURE__ */ new Set(["-n", "-p", "-a", "-l", "-w", "-c", "-d", "-t", "-T", "-U", "-u", "-W", "-X", "-S", "-h", "-v"]),
	php: /* @__PURE__ */ new Set(["-n", "-f", "-h", "-v", "-w", "--help", "--version"])
};
function valueOptKind(a, valueOpts) {
	if (valueOpts.has(a)) return "exact";
	for (const opt of valueOpts) {
		if (!a.startsWith(opt) || a.length <= opt.length) continue;
		if (opt.startsWith("--")) {
			if (a.startsWith(`${opt}=`)) return "glued";
			continue;
		}
		return "glued";
	}
	return null;
}
function interpreterFamily(name) {
	const base = name.replace(/^.*\//, "").toLowerCase();
	if (/^python[0-9.]*$/.test(base)) return "python";
	if (base === "node") return "node";
	if (base === "ruby") return "ruby";
	if (base === "perl") return "perl";
	if (base === "php") return "php";
	return null;
}
function tokenizePipeRhs(s) {
	const tokens = [];
	let i = 0;
	const readSingleQuoted = () => {
		i++;
		let tok = "";
		while (i < s.length && s[i] !== "'") {
			tok += s[i];
			i++;
		}
		if (i < s.length) i++;
		return tok;
	};
	const readDoubleQuoted = () => {
		i++;
		let tok = "";
		while (i < s.length && s[i] !== '"') {
			if (s[i] === "\\" && i + 1 < s.length) {
				const n = s[i + 1];
				if (n === '"' || n === "\\") {
					tok += n;
					i += 2;
					continue;
				}
			}
			tok += s[i];
			i++;
		}
		if (i < s.length) i++;
		return tok;
	};
	while (i < s.length) {
		const ch = s[i];
		if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") break;
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		let tok = "";
		while (i < s.length) {
			const c = s[i];
			if (/\s/.test(c) || c === ";" || c === "|" || c === "&" || c === "\n") break;
			if (c === "'") {
				tok += readSingleQuoted();
				continue;
			}
			if (c === '"') {
				tok += readDoubleQuoted();
				continue;
			}
			if (c === "\\" && i + 1 < s.length) {
				tok += "\\";
				tok += s[i + 1];
				i += 2;
				continue;
			}
			tok += c;
			i++;
		}
		if (tok.length > 0) tokens.push(tok);
	}
	return tokens;
}
function isKernelFsPath(n) {
	return n === "/dev" || n === "/proc" || n.startsWith("/dev/") || n.startsWith("/proc/");
}
function isStdinProgramPath(a, cwdCandidates) {
	if (a === "-") return true;
	const n = posix.normalize(a);
	if (n === "-") return true;
	if (/^(?:\.\.\/)+(?:dev|proc)(?:\/|$)/.test(n)) return true;
	if (posix.isAbsolute(n)) return isKernelFsPath(n);
	if (cwdCandidates === null) return true;
	if (cwdCandidates.length === 0) return true;
	for (const c of cwdCandidates) {
		if (isKernelFsPath(posix.normalize(posix.join(c, n)))) return true;
	}
	return false;
}
function programArgIsShellExpanded(a) {
	if (a.startsWith("~")) return true;
	if (/[*?[{]/.test(a)) return true;
	if (/[`$]/.test(a)) return true;
	if (a.includes("\\")) return true;
	return false;
}
function isInputRedirectOrProcSub(tok) {
	if (/^<\(/.test(tok) || /^>\(/.test(tok)) return true;
	if (/^&>/.test(tok)) return false;
	if (/^(?:\d*)>/.test(tok)) return false;
	if (/^(?:\d*)(?:<<|<>|<&|<)/.test(tok)) return true;
	return tok === "<";
}
function programArgIsDenied(a, cwdCandidates) {
	return programArgIsShellExpanded(a) || isStdinProgramPath(a, cwdCandidates);
}
function hookInputCwd(input) {
	const rec = input;
	if (typeof rec.cwd === "string" && rec.cwd.length > 0) return rec.cwd;
	if (typeof input.project_dir === "string" && input.project_dir.length > 0) {
		return input.project_dir;
	}
	return null;
}
function isDirChangeWord(w) {
	return w === "cd" || w === "pushd" || w === "popd" || w === "chdir";
}
function isOpaqueDirEffectWord(w) {
	return w === "eval" || w === "source" || w === ".";
}
function tokenEmbedsDirChangeWord(tok) {
	if (!/\s/.test(tok)) return false;
	return /(?:^|[\s;|&()])(cd|pushd|popd|chdir)(?=[\s;|&()]|$)/.test(tok);
}
function isRedirectionToken(tok) {
	if (tok === "<" || tok === ">" || tok === ">>" || tok === "&>" || tok === "&>>") {
		return true;
	}
	if (/^&>/.test(tok)) return true;
	if (/^(?:\d*)>{1,2}/.test(tok)) return true;
	if (/^(?:\d*)(?:<<|<>|<&|<)/.test(tok)) return true;
	return false;
}
function applyDirChangesInSegment(tokens, addTarget) {
	if (tokens.length === 0) return "ok";
	const words = tokens.map((t) => unwrapToken(t));
	if (words.some(isRedirectionToken)) return "unknown";
	for (let i = 0; i < words.length; i++) {
		const rawWord = words[i];
		if (tokenEmbedsDirChangeWord(rawWord)) return "unknown";
		const head = rawWord.replace(/\\/g, "");
		if (isOpaqueDirEffectWord(head)) return "unknown";
		if (!isDirChangeWord(head)) continue;
		if (head === "popd") return "unknown";
		const operands = [];
		for (let j = i + 1; j < words.length; j++) {
			const w = words[j].replace(/\\/g, "");
			if (isDirChangeWord(w) || isOpaqueDirEffectWord(w)) break;
			operands.push(words[j]);
		}
		if (operands.length === 0) return "unknown";
		if (operands.length !== 1) return "unknown";
		const target = operands[0];
		if (target === "-") return "unknown";
		if (head === "pushd" && /^[+-]\d+$/.test(target)) return "unknown";
		if (target.startsWith("-") && target !== "-") return "unknown";
		if (programArgIsShellExpanded(target)) return "unknown";
		if (isDirChangeWord(target.replace(/\\/g, ""))) return "unknown";
		if (tokenEmbedsDirChangeWord(target)) return "unknown";
		const cleaned = target.replace(/\\/g, "");
		if ((head === "cd" || head === "pushd" || head === "chdir") && isCdpathEligibleTarget(cleaned)) {
			return "unknown";
		}
		if (!addTarget(cleaned)) return "unknown";
	}
	return "ok";
}
var CWD_CANDIDATE_CAP = 32;
var CWD_DIR_CHANGE_CAP = 32;
function isCdpathEligibleTarget(target) {
	if (posix.isAbsolute(target)) return false;
	if (target.startsWith("./") || target.startsWith("../")) return false;
	return true;
}
function cdpathMayAffectCommand(fullCommand) {
	if (typeof process.env.CDPATH === "string" && process.env.CDPATH.length > 0) {
		return true;
	}
	if (/\bCDPATH\b/.test(fullCommand)) return true;
	if (/\b(?:read|declare|typeset|export|local|mapfile|readarray|let)\b/.test(fullCommand)) {
		return true;
	}
	if (/\bprintf\b[^\n;|&]{0,120}-v\b/.test(fullCommand)) return true;
	if (/\b(?:eval|source)\b/.test(fullCommand)) return true;
	if (/(?:^|[\s;|&()])\.(?=[\s;|&()]|$)/.test(fullCommand)) return true;
	return false;
}
function addCwdCandidateTarget(candidates, target, state) {
	if (state.dirChanges >= CWD_DIR_CHANGE_CAP) return false;
	state.dirChanges++;
	if (state.cdpathRisk && isCdpathEligibleTarget(target)) return false;
	if (posix.isAbsolute(target)) {
		if (candidates.size >= CWD_CANDIDATE_CAP) return false;
		candidates.add(posix.normalize(target));
		return candidates.size <= CWD_CANDIDATE_CAP;
	}
	if (candidates.size === 0) return false;
	const next = new Set(candidates);
	for (const c of candidates) {
		next.add(posix.normalize(posix.join(c, target)));
		if (next.size > CWD_CANDIDATE_CAP) return false;
	}
	candidates.clear();
	for (const p of next) candidates.add(p);
	return true;
}
function resolveCwdCandidates(prefix, baseCandidates, fullCommand) {
	if (baseCandidates === null) return null;
	const cdpathRisk = cdpathMayAffectCommand(fullCommand);
	const candidates = /* @__PURE__ */ new Set();
	for (const c of baseCandidates) {
		if (c.length > 0) candidates.add(posix.normalize(c));
	}
	const state = { dirChanges: 0, cdpathRisk };
	let pos = 0;
	const n = prefix.length;
	const addTarget = (target) => addCwdCandidateTarget(candidates, target, state);
	while (pos < n) {
		while (pos < n && /\s/.test(prefix[pos])) pos++;
		if (pos >= n) break;
		const ch0 = prefix[pos];
		if (ch0 === "(" || ch0 === "{") {
			pos++;
			continue;
		}
		if (ch0 === ")" || ch0 === "}") {
			pos++;
			continue;
		}
		let end = pos;
		while (end < n) {
			const c = prefix[end];
			if (c === '"' || c === "'") {
				const q = c;
				end++;
				while (end < n && prefix[end] !== q) {
					if (q === '"' && prefix[end] === "\\" && end + 1 < n) end += 2;
					else end++;
				}
				if (end < n) end++;
				continue;
			}
			if (c === "(" || c === "{" || c === ")" || c === "}") break;
			if (c === ";" || c === "\n" || c === "|") break;
			if (c === "&") break;
			end++;
		}
		const segment = prefix.slice(pos, end).trim();
		if (segment.length > 0) {
			const applied = applyDirChangesInSegment(tokenizePipeRhs(segment), addTarget);
			if (applied === "unknown") return null;
		}
		if (end >= n) break;
		const sep2 = prefix[end];
		if (sep2 === "|") {
			pos = prefix[end + 1] === "|" ? end + 2 : end + 1;
			continue;
		}
		if (sep2 === ";" || sep2 === "\n") {
			pos = end + 1;
			continue;
		}
		if (sep2 === "&") {
			pos = prefix[end + 1] === "&" ? end + 2 : end + 1;
			continue;
		}
		if (sep2 === "(" || sep2 === "{" || sep2 === ")" || sep2 === "}") {
			pos = end + 1;
			continue;
		}
		pos = end;
	}
	return [...candidates];
}
function commandBasename(tok) {
	const u = unescapeInterpreterName(unwrapToken(tok));
	const slash = u.lastIndexOf("/");
	return (slash >= 0 ? u.slice(slash + 1) : u).toLowerCase();
}
var SHELL_BASENAMES = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh"]);
function skipOneFrontWrapper(tokens, startIdx) {
	if (startIdx >= tokens.length) return { kind: "not" };
	const base = commandBasename(tokens[startIdx]);
	let i = startIdx + 1;
	if (base === "nohup") {
		return { kind: "skip", nextIdx: i };
	}
	if (base === "catchsegv") {
		return { kind: "skip", nextIdx: i };
	}
	if (base === "setsid") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "-c" || a === "-f" || a === "-w" || a === "--ctty" || a === "--fork" || a === "--wait") {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "ionice") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "-t" || a === "--ignore") {
				i++;
				continue;
			}
			if (a.startsWith("--class=") || a.startsWith("--classdata=")) {
				i++;
				continue;
			}
			if (a === "-c" || a === "--class" || a === "-n" || a === "--classdata") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (/^-[cn].+/.test(a)) {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "time") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "-p" || a === "--portability" || a === "-a" || a === "--append" || a === "-v" || a === "--verbose") {
				i++;
				continue;
			}
			if (a.startsWith("--format=") || a.startsWith("--output=")) {
				i++;
				continue;
			}
			if (a === "-f" || a === "--format" || a === "-o" || a === "--output") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (/^-f.+/.test(a) || /^-o.+/.test(a)) {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "exec") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "-a") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (a === "-c" || a === "-l") {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "command") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "-p" || a === "-v" || a === "-V") {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "nice") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a.startsWith("--adjustment=")) {
				i++;
				continue;
			}
			if (a === "-n" || a === "--adjustment") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (/^-n.+/.test(a)) {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "stdbuf") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a.startsWith("--input-size=") || a.startsWith("--output-size=") || a.startsWith("--error-size=")) {
				i++;
				continue;
			}
			if (a === "--input-size" || a === "--output-size" || a === "--error-size") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (/^-[ioe]/.test(a)) {
				if (/^-[ioe].+/.test(a)) {
					i++;
					continue;
				}
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	if (base === "timeout") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "--preserve-status" || a === "--foreground" || a === "--verbose" || a === "-v" || a === "-p" || a === "-f") {
				i++;
				continue;
			}
			if (a.startsWith("--signal=") || a.startsWith("--kill-after=")) {
				i++;
				continue;
			}
			if (a === "--signal" || a === "--kill-after" || a === "-s" || a === "-k") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		if (i >= tokens.length) return { kind: "deny" };
		i++;
		return { kind: "skip", nextIdx: i };
	}
	if (base === "watch") {
		while (i < tokens.length) {
			const a = unwrapToken(tokens[i]);
			if (a === "--") {
				i++;
				break;
			}
			if (a === "-t" || a === "--no-title" || a === "-c" || a === "--color" || a === "-p" || a === "--precise" || a === "-e" || a === "--errexit" || a === "-g" || a === "--chgexit" || a === "-b" || a === "--beep" || a === "-w" || a === "--no-redraw" || a === "-x" || a === "--exec" || a === "-d" || a === "--differences" || a.startsWith("--differences=")) {
				i++;
				continue;
			}
			if (a.startsWith("--interval=") || a.startsWith("--equexit=")) {
				i++;
				continue;
			}
			if (a === "-n" || a === "--interval" || a === "-q" || a === "--equexit") {
				if (i + 1 >= tokens.length) return { kind: "deny" };
				i += 2;
				continue;
			}
			if (/^-n.+/.test(a)) {
				i++;
				continue;
			}
			if (a.startsWith("-") && a !== "-") return { kind: "deny" };
			break;
		}
		return { kind: "skip", nextIdx: i };
	}
	return { kind: "not" };
}
function applyInterpreterFrontChdir(tokens, startIdx, candidates, fullCommand) {
	let unknownCwd = candidates === null;
	let denyProgram = false;
	let execBody = null;
	const set = new Set(candidates ?? []);
	const state = {
		dirChanges: 0,
		cdpathRisk: cdpathMayAffectCommand(fullCommand)
	};
	let idx = startIdx;
	const addTarget = (raw) => {
		const target = unwrapToken(raw).replace(/\\/g, "");
		if (target.length === 0 || programArgIsShellExpanded(target) || target === "-") {
			unknownCwd = true;
			return;
		}
		if (!addCwdCandidateTarget(set, target, state)) unknownCwd = true;
	};
	const takeValue = () => {
		if (idx + 1 >= tokens.length) return null;
		idx++;
		return unwrapToken(tokens[idx]);
	};
	while (idx < tokens.length) {
		const wrap = skipOneFrontWrapper(tokens, idx);
		if (wrap.kind === "deny") {
			denyProgram = true;
			break;
		}
		if (wrap.kind === "skip") {
			idx = wrap.nextIdx;
			continue;
		}
		const t = commandBasename(tokens[idx]);
		if (t === "env") {
			idx++;
			while (idx < tokens.length) {
				const a = unwrapToken(tokens[idx]);
				if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
					idx++;
					continue;
				}
				if (a === "--") {
					idx++;
					break;
				}
				if (a.startsWith("--")) {
					if (a === "--chdir") {
						const v = takeValue();
						if (v === null) {
							denyProgram = true;
							break;
						}
						addTarget(v);
						idx++;
						continue;
					}
					if (a.startsWith("--chdir=")) {
						addTarget(a.slice("--chdir=".length));
						idx++;
						continue;
					}
					if (a === "--unset") {
						if (takeValue() === null) {
							denyProgram = true;
							break;
						}
						idx++;
						continue;
					}
					if (a.startsWith("--unset=")) {
						idx++;
						continue;
					}
					if (a === "--ignore-environment" || a === "--debug") {
						idx++;
						continue;
					}
					denyProgram = true;
					break;
				}
				if (a.startsWith("-") && a !== "-") {
					let p = 1;
					let clusterBad = false;
					while (p < a.length) {
						const ch = a[p];
						if (ch === "C") {
							const glued = a.slice(p + 1);
							if (glued.length > 0) {
								addTarget(glued);
								p = a.length;
							} else {
								const v = takeValue();
								if (v === null) {
									clusterBad = true;
									break;
								}
								addTarget(v);
								p = a.length;
							}
							continue;
						}
						if (ch === "u" || ch === "P") {
							const glued = a.slice(p + 1);
							if (glued.length > 0) {
								p = a.length;
							} else if (takeValue() === null) {
								clusterBad = true;
								break;
							} else {
								p = a.length;
							}
							continue;
						}
						if (ch === "i" || ch === "0" || ch === "v") {
							p++;
							continue;
						}
						clusterBad = true;
						break;
					}
					if (clusterBad) {
						denyProgram = true;
						break;
					}
					idx++;
					continue;
				}
				break;
			}
			if (denyProgram) break;
			continue;
		}
		if (t === "sudo") {
			idx++;
			while (idx < tokens.length) {
				const a = unwrapToken(tokens[idx]);
				if (a === "--") {
					idx++;
					break;
				}
				if (a.startsWith("--")) {
					if (a === "--chdir") {
						const v = takeValue();
						if (v === null) {
							denyProgram = true;
							break;
						}
						addTarget(v);
						idx++;
						continue;
					}
					if (a.startsWith("--chdir=")) {
						addTarget(a.slice("--chdir=".length));
						idx++;
						continue;
					}
					if (a === "--shell") {
						idx++;
						continue;
					}
					if (a === "--login") {
						unknownCwd = true;
						idx++;
						continue;
					}
					denyProgram = true;
					break;
				}
				if (a.startsWith("-") && a !== "-") {
					let p = 1;
					let clusterBad = false;
					while (p < a.length) {
						const ch = a[p];
						if (ch === "D") {
							const glued = a.slice(p + 1);
							if (glued.length > 0) {
								addTarget(glued);
								p = a.length;
							} else {
								const v = takeValue();
								if (v === null) {
									clusterBad = true;
									break;
								}
								addTarget(v);
								p = a.length;
							}
							continue;
						}
						if (ch === "u" || ch === "g" || ch === "U" || ch === "p" || ch === "C") {
							const glued = a.slice(p + 1);
							if (glued.length > 0) {
								p = a.length;
							} else if (takeValue() === null) {
								clusterBad = true;
								break;
							} else {
								p = a.length;
							}
							continue;
						}
						if (ch === "E" || ch === "H" || ch === "n" || ch === "k" || ch === "K" || ch === "b" || ch === "P" || ch === "s") {
							p++;
							continue;
						}
						if (ch === "i") {
							unknownCwd = true;
							p++;
							continue;
						}
						clusterBad = true;
						break;
					}
					if (clusterBad) {
						denyProgram = true;
						break;
					}
					idx++;
					continue;
				}
				break;
			}
			if (denyProgram) break;
			if (idx >= tokens.length) {
				denyProgram = true;
				break;
			}
			const utilBase = commandBasename(tokens[idx]);
			if (SHELL_BASENAMES.has(utilBase) && idx + 1 >= tokens.length) {
				denyProgram = true;
				break;
			}
			continue;
		}
		if (t === "su" || t === "runuser") {
			idx++;
			let sawCommand = false;
			let body = null;
			while (idx < tokens.length) {
				const a = unwrapToken(tokens[idx]);
				if (a === "--") {
					idx++;
					break;
				}
				if (a === "-" || a === "-l" || a === "--login") {
					unknownCwd = true;
					idx++;
					continue;
				}
				if (a === "-c" || a === "--command") {
					const v = takeValue();
					if (v === null) {
						denyProgram = true;
						break;
					}
					body = v;
					sawCommand = true;
					idx++;
					continue;
				}
				if (a.startsWith("--command=")) {
					body = a.slice("--command=".length);
					sawCommand = true;
					idx++;
					continue;
				}
				if (a === "-u" || a === "--user") {
					if (takeValue() === null) {
						denyProgram = true;
						break;
					}
					idx++;
					continue;
				}
				if (a.startsWith("--user=")) {
					idx++;
					continue;
				}
				if (a.startsWith("-") && a !== "-") {
					denyProgram = true;
					break;
				}
				idx++;
			}
			if (denyProgram) break;
			if (sawCommand && body !== null) {
				execBody = body;
				break;
			}
			if (idx >= tokens.length) {
				denyProgram = true;
				break;
			}
			continue;
		}
		break;
	}
	return {
		nextIdx: idx,
		candidates: unknownCwd || denyProgram ? null : [...set],
		denyProgram,
		execBody
	};
}
function interpreterArgsAreStdinProgram(family, args, cwdCandidates) {
	if (args.length === 0) return true;
	if (args.some(isInputRedirectOrProcSub)) return true;
	const codeFlags = CODE_FLAGS[family];
	const valueOpts = VALUE_OPTS[family];
	const booleans = BOOLEAN_FLAGS[family];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const vKind = valueOptKind(a, valueOpts);
		if (vKind === "exact") {
			if (i + 1 < args.length) i++;
			continue;
		}
		if (vKind === "glued") continue;
		if (codeFlags.has(a)) return false;
		if (booleans.has(a)) continue;
		if (family === "ruby" && a.startsWith("-x/")) continue;
		if (family === "perl" && /^-0[0-9]*$/.test(a)) continue;
		if (/^-[A-Za-z0-9]+$/.test(a) && a.length > 2) {
			let denyCluster = false;
			let allowCluster = false;
			for (let k = 1; k < a.length; k++) {
				const flag = `-${a[k]}`;
				if (valueOpts.has(flag)) {
					if (k + 1 < a.length) {
						break;
					}
					if (i + 1 < args.length) i++;
					break;
				}
				if (codeFlags.has(flag)) {
					allowCluster = true;
					break;
				}
				if (booleans.has(flag)) continue;
				denyCluster = true;
				break;
			}
			if (allowCluster) return false;
			if (denyCluster) return true;
			continue;
		}
		if (a === "--") {
			if (i + 1 >= args.length) return true;
			return programArgIsDenied(args[i + 1], cwdCandidates);
		}
		if (/^&>/.test(a) || /^(?:\d*)>/.test(a)) {
			if (/^(?:\d*)>{1,2}$/.test(a) || a === "&>" || a === "&>>") {
				if (i + 1 < args.length) i++;
			}
			continue;
		}
		if (programArgIsDenied(a, cwdCandidates)) return true;
		if (a.startsWith("-")) return true;
		return false;
	}
	return true;
}
function findUnquotedPipeIndexes(cmd) {
	const pipes = [];
	let i = 0;
	while (i < cmd.length) {
		const ch = cmd[i];
		if (ch === "'") {
			i++;
			while (i < cmd.length && cmd[i] !== "'") i++;
			if (i < cmd.length) i++;
			continue;
		}
		if (ch === '"') {
			i++;
			while (i < cmd.length && cmd[i] !== '"') {
				if (cmd[i] === "\\" && i + 1 < cmd.length) {
					const n = cmd[i + 1];
					if (n === '"' || n === "\\") {
						i += 2;
						continue;
					}
				}
				i++;
			}
			if (i < cmd.length) i++;
			continue;
		}
		if (ch === "\\" && i + 1 < cmd.length) {
			i += 2;
			continue;
		}
		if (ch === "|") pipes.push(i);
		i++;
	}
	return pipes;
}
function pipeToInterpreterStdinProgram(denyScan, quoteIntact, baseCandidates) {
	const denyPipes = [];
	for (let i = 0; i < denyScan.length; i++) {
		if (denyScan[i] === "|") denyPipes.push(i);
	}
	const intactPipes = findUnquotedPipeIndexes(quoteIntact);
	if (denyPipes.length !== intactPipes.length) {
		for (const pipe of intactPipes) {
			const left = quoteIntact.slice(Math.max(0, pipe - 200), pipe);
			if (!FETCHER_RE.test(left)) continue;
			const cwdCandidates = resolveCwdCandidates(
				quoteIntact.slice(0, pipe),
				baseCandidates,
				quoteIntact
			);
			if (rhsIsStdinInterpreter(
				tokenizePipeRhs(quoteIntact.slice(pipe + 1)),
				cwdCandidates,
				quoteIntact
			)) {
				return true;
			}
		}
		return false;
	}
	for (let i = 0; i < denyPipes.length; i++) {
		const dPipe = denyPipes[i];
		const left = denyScan.slice(Math.max(0, dPipe - 200), dPipe);
		if (!FETCHER_RE.test(left)) continue;
		const pipe = intactPipes[i];
		const cwdCandidates = resolveCwdCandidates(
			quoteIntact.slice(0, pipe),
			baseCandidates,
			quoteIntact
		);
		const tokens = tokenizePipeRhs(quoteIntact.slice(pipe + 1));
		if (rhsIsStdinInterpreter(tokens, cwdCandidates, quoteIntact)) return true;
	}
	return false;
}
function collapseHorizontalWhitespace(cmd) {
	return cmd.replace(/\\\r?\n/g, "").replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").trim();
}
function extractExecutedQuoteBodies(raw) {
	const bodies = [];
	let cmdStart = 0;
	let segStart = 0;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '"' || ch === "'") {
			const q = ch;
			let j = i + 1;
			let content = "";
			while (j < raw.length && raw[j] !== q) {
				if (q === '"' && raw[j] === "\\" && j + 1 < raw.length) {
					content += raw[j];
					content += raw[j + 1];
					j += 2;
					continue;
				}
				content += raw[j];
				j++;
			}
			const seg = raw.slice(segStart, i);
			if (execGovernsQuote(seg, raw.slice(cmdStart, i))) {
				bodies.push({ body: content, prefix: raw.slice(0, i) });
			} else if (q === '"' && /\$\(|<\(|>\(|`/.test(content)) {
				for (const inner of extractExecutedQuoteBodies(content)) {
					bodies.push(inner);
				}
			}
			i = j;
			segStart = i + 1;
			continue;
		}
		if (ch === ";" || ch === "\n" || ch === "&" || ch === "|" || ch === "(") {
			if (ch === "(" && i > 0 && (raw[i - 1] === "$" || raw[i - 1] === "<" || raw[i - 1] === ">")) {
				continue;
			}
			if (ch === "\n" && i > 0 && raw[i - 1] === "\\") continue;
			if (ch === "\n" && i > 1 && raw[i - 1] === "\r" && raw[i - 2] === "\\") continue;
			cmdStart = i + 1;
			segStart = i + 1;
		}
	}
	return bodies;
}
var MAX_EXEC_QUOTE_DEPTH = 8;
function scanFetcherInterpreterPipes(rawCmd, baseCandidates, depth = 0) {
	if (depth > MAX_EXEC_QUOTE_DEPTH) return false;
	const blanked = blankQuotedHeredocBodies(rawCmd);
	const denyScan = normalizeSingle(egressDenyScanView(blanked));
	const quoteIntact = collapseHorizontalWhitespace(blanked);
	if (pipeToInterpreterStdinProgram(denyScan, quoteIntact, baseCandidates)) return true;
	for (const { body, prefix } of extractExecutedQuoteBodies(blanked)) {
		const outer = resolveCwdCandidates(prefix, baseCandidates, blanked);
		if (scanFetcherInterpreterPipes(body, outer, depth + 1)) return true;
	}
	return false;
}
function unwrapToken(tok) {
	if (tok.length >= 2) {
		const a = tok[0];
		const b = tok[tok.length - 1];
		if ((a === '"' || a === "'") && a === b) return tok.slice(1, -1);
	}
	return tok;
}
function unescapeInterpreterName(name) {
	return name.replace(/\\/g, "");
}
function rhsIsStdinInterpreter(tokens, cwdCandidates, fullCommand) {
	const unwrapped = tokens.map(unwrapToken);
	const front = applyInterpreterFrontChdir(unwrapped, 0, cwdCandidates, fullCommand);
	if (front.denyProgram) return true;
	if (front.execBody !== null) {
		if (hasUnquotedShellSeparator(front.execBody)) return true;
		return rhsIsStdinInterpreter(
			tokenizePipeRhs(front.execBody),
			front.candidates,
			fullCommand
		);
	}
	const idx = front.nextIdx;
	const resolvedCandidates = front.candidates;
	if (idx >= unwrapped.length) return false;
	const name = unescapeInterpreterName(unwrapped[idx]);
	if (!INTERPRETER_NAME_RE.test(name)) return false;
	const family = interpreterFamily(name);
	return Boolean(
		family && interpreterArgsAreStdinProgram(family, unwrapped.slice(idx + 1), resolvedCandidates)
	);
}
function hasUnquotedShellSeparator(s) {
	let i = 0;
	while (i < s.length) {
		const c = s[i];
		if (c === "'") {
			i++;
			while (i < s.length && s[i] !== "'") i++;
			if (i < s.length) i++;
			continue;
		}
		if (c === '"') {
			i++;
			while (i < s.length && s[i] !== '"') {
				if (s[i] === "\\" && i + 1 < s.length) {
					i += 2;
					continue;
				}
				i++;
			}
			if (i < s.length) i++;
			continue;
		}
		if (c === "\\" && i + 1 < s.length) {
			i += 2;
			continue;
		}
		if (c === "\n" || c === ";" || c === "|" || c === "&") return true;
		i++;
	}
	return false;
}
var MAX_SU_RUNUSER_GOVERN_WORDS = 64;
function isSuRunuserToken(tok) {
	let b = commandBasename(tok);
	if (b === "su" || b === "runuser") return true;
	b = b.replace(/^\$\(/, "").replace(/^[<>]\(/, "").replace(/^`+/, "");
	b = b.replace(/[)`]+$/, "");
	return b === "su" || b === "runuser";
}
function suOptionsGovernQuote(optionTokens) {
	let walked = 0;
	for (let j = 0; j < optionTokens.length; j++) {
		walked++;
		if (walked > MAX_SU_RUNUSER_GOVERN_WORDS) return true;
		const a = unwrapToken(optionTokens[j]);
		if (a === "--") return false;
		if (a === "-c" || a === "--command") return j + 1 >= optionTokens.length;
		if (a.startsWith("--command=")) return a.length === "--command=".length;
		if (/^-[A-Za-z]*c$/.test(a)) return j + 1 >= optionTokens.length;
		if (a === "-u" || a === "--user") {
			if (j + 1 < optionTokens.length) {
				j++;
				walked++;
				if (walked > MAX_SU_RUNUSER_GOVERN_WORDS) return true;
			}
			continue;
		}
		if (a.startsWith("--user=")) continue;
		if (a === "-" || a === "-l" || a === "--login" || a === "-m" || a === "-p" || a === "--preserve-environment") {
			continue;
		}
		if (a.startsWith("-")) return true;
	}
	return false;
}
function segmentHasGoverningSuRunuser(segment) {
	let i = 0;
	const n = segment.length;
	const skipWs = () => {
		while (i < n) {
			if (/\s/.test(segment[i])) {
				i++;
				continue;
			}
			if (segment[i] === "\\" && i + 1 < n && segment[i + 1] === "\n") {
				i += 2;
				continue;
			}
			if (segment[i] === "\\" && i + 2 < n && segment[i + 1] === "\r" && segment[i + 2] === "\n") {
				i += 3;
				continue;
			}
			break;
		}
	};
	const readToken = () => {
		skipWs();
		if (i >= n) return null;
		const start = i;
		while (i < n) {
			const c = segment[i];
			if (/\s/.test(c) || c === ";" || c === "|" || c === "&" || c === "\n") break;
			if (c === "\\" && i + 1 < n && segment[i + 1] === "\n") break;
			if (c === "\\" && i + 2 < n && segment[i + 1] === "\r" && segment[i + 2] === "\n") break;
			if (c === "'") {
				i++;
				while (i < n && segment[i] !== "'") i++;
				if (i < n) i++;
				continue;
			}
			if (c === '"') {
				i++;
				while (i < n && segment[i] !== '"') {
					if (segment[i] === "\\" && i + 1 < n) {
						i += 2;
						continue;
					}
					i++;
				}
				if (i < n) i++;
				continue;
			}
			if (c === "\\" && i + 1 < n) {
				i += 2;
				continue;
			}
			i++;
		}
		return start === i ? null : segment.slice(start, i);
	};
	const lower = segment.toLowerCase();
	while (i < n) {
		if (segment[i] === ";" || segment[i] === "\n" || segment[i] === "|" || segment[i] === "&") break;
		skipWs();
		if (i >= n) break;
		let hit = lower.indexOf("su", i);
		const hitRu = lower.indexOf("runuser", i);
		if (hitRu >= 0 && (hit < 0 || hitRu < hit)) hit = hitRu;
		if (hit < 0) break;
		let at = hit;
		while (at > i) {
			const p = segment[at - 1];
			if (p === "\\" || p === "`" || p === '"' || p === "'") {
				at--;
				continue;
			}
			if (at >= 2 && segment.slice(at - 2, at) === "$(") {
				at -= 2;
				continue;
			}
			if (at >= 2 && (segment.slice(at - 2, at) === "<(" || segment.slice(at - 2, at) === ">(")) {
				at -= 2;
				continue;
			}
			if (p === "/") {
				at--;
				while (at > i && /[\w.-]/.test(segment[at - 1])) at--;
				continue;
			}
			break;
		}
		if (at > 0 && /[^\s;|&"'`$()\\/]/.test(segment[at - 1])) {
			i = hit + 1;
			continue;
		}
		i = at;
		const tok = readToken();
		if (tok === null) break;
		if (!isSuRunuserToken(tok)) {
			if (i <= hit) i = hit + 1;
			continue;
		}
		const optionTokens = [];
		let capped = false;
		for (; ; ) {
			const save = i;
			const opt = readToken();
			if (opt === null) break;
			if (isSuRunuserToken(opt)) {
				i = save;
				break;
			}
			optionTokens.push(opt);
			if (optionTokens.length > MAX_SU_RUNUSER_GOVERN_WORDS) {
				capped = true;
				break;
			}
		}
		if (capped || suOptionsGovernQuote(optionTokens)) return true;
	}
	return false;
}
function suRunuserGovernsExecutedQuote(prefix) {
	if (!/su|runuser/i.test(prefix)) return false;
	const continued = prefix.replace(/\\\r?\n/g, " ");
	const collapsed = /[^\S\n]{2,}/.test(continued) ? continued.replace(/[^\S\n]{2,}/g, " ") : continued;
	let start = 0;
	for (let i = collapsed.length - 1; i >= 0; i--) {
		const ch = collapsed[i];
		if (ch === ";" || ch === "\n" || ch === "&" || ch === "|") {
			start = i + 1;
			break;
		}
		if (ch === "(") {
			const prev = i > 0 ? collapsed[i - 1] : "";
			if (prev === "$" || prev === "<" || prev === ">") continue;
			start = i + 1;
			break;
		}
	}
	return segmentHasGoverningSuRunuser(start === 0 ? collapsed : collapsed.slice(start));
}
function execGovernsQuote(seg, simpleCmd = seg) {
	const p = seg.slice(-200);
	return /\beval\s*$/i.test(p) || /\b(?:ba|z|k|da)?sh\b[^\n]{0,120}\s-[A-Za-z]*c\b\s*$/i.test(p) || suRunuserGovernsExecutedQuote(simpleCmd) || /\bpython[0-9.]*\b[^\n]{0,120}\s-c\b\s*$/i.test(p) || /\b(?:node|perl|ruby)\b[^\n]{0,120}\s-e\b\s*$/i.test(p) || /\bphp\b[^\n]{0,120}\s-r\b\s*$/i.test(p);
}
function egressDenyScanView(raw) {
	let out = "";
	let cmdStart = 0;
	let runStart = 0;
	let segStart = 0;
	const flushRun = (upto) => {
		if (upto > runStart) out += raw.slice(runStart, upto);
	};
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '"' || ch === "'") {
			flushRun(i);
			const seg = raw.slice(segStart, i);
			const q = ch;
			let j = i + 1;
			let content = "";
			while (j < raw.length && raw[j] !== q) {
				if (q === '"' && raw[j] === "\\" && j + 1 < raw.length) {
					content += raw[j + 1];
					j += 2;
					continue;
				}
				content += raw[j];
				j++;
			}
			if (execGovernsQuote(seg, raw.slice(cmdStart, i))) out += ` ${content} `;
			else if (q === '"' && /\$\(|<\(|>\(|`/.test(content)) {
				for (const { body } of extractExecutedQuoteBodies(content)) {
					out += ` ${body} `;
				}
			}
			i = j;
			runStart = i + 1;
			segStart = i + 1;
			continue;
		}
		if (ch === ";" || ch === "\n" || ch === "&" || ch === "|" || ch === "(") {
			if (ch === "(" && i > 0 && (raw[i - 1] === "$" || raw[i - 1] === "<" || raw[i - 1] === ">")) {
				continue;
			}
			if (ch === "\n" && i > 0 && raw[i - 1] === "\\") continue;
			if (ch === "\n" && i > 1 && raw[i - 1] === "\r" && raw[i - 2] === "\\") continue;
			flushRun(i + 1);
			cmdStart = i + 1;
			runStart = i + 1;
			segStart = i + 1;
		}
	}
	flushRun(raw.length);
	return out;
}
function networkEgressGuard(input, ctx = NOOP_CTX) {
	const raw = input.tool_input?.command || "";
	if (!raw) return outputSilentSuccess();
	const heredocBlanked = blankQuotedHeredocBodies(raw);
	const denyScan = normalizeSingle(egressDenyScanView(heredocBlanked));
	for (const { re, label } of DENY_REGEX) {
		if (re.test(denyScan)) {
			ctx.log(HOOK_NAME2, `BLOCKED: ${label}`);
			ctx.logPermission("deny", label, input);
			return outputDeny(
				`Blocked remote-code-execution pattern: ${label}

Fetching content from the network and executing it in one step is a common exfiltration / supply-chain vector and has been blocked. If this is intentional, download to a file, inspect it, then run it as a separate reviewed step.`
			);
		}
	}
	const hookCwd = hookInputCwd(input);
	const baseCandidates = hookCwd !== null && hookCwd.length > 0 ? [hookCwd] : [];
	if (scanFetcherInterpreterPipes(raw, baseCandidates)) {
		const label = "curl|interpreter: pipes fetched content to an interpreter";
		ctx.log(HOOK_NAME2, `BLOCKED: ${label}`);
		ctx.logPermission("deny", label, input);
		return outputDeny(
			`Blocked remote-code-execution pattern: ${label}

Fetching content from the network and executing it in one step is a common exfiltration / supply-chain vector and has been blocked. If this is intentional, download to a file, inspect it, then run it as a separate reviewed step.`
		);
	}
	return outputSilentSuccess();
}

// src/pretool/bash/npm-ci-symlink-guard.ts
import { isAbsolute, join as join6, resolve as resolve3 } from "node:path";

// src/lib/fs-probe.ts
import { lstatSync, readdirSync, realpathSync as realpathSync2, statSync as statSync4 } from "node:fs";
function listSubdirs(path2) {
	try {
		return readdirSync(path2, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	} catch {
		return [];
	}
}
function isSymlinkPath(path2) {
	try {
		return lstatSync(path2).isSymbolicLink();
	} catch (err) {
		const code = err.code;
		return !(code === "ENOENT" || code === "ENOTDIR");
	}
}
function realpathPath(path2) {
	try {
		return realpathSync2.native(path2);
	} catch {
		return null;
	}
}
function isDirPath(path2) {
	try {
		return statSync4(path2).isDirectory();
	} catch {
		return null;
	}
}

// src/pretool/bash/npm-ci-symlink-guard.ts
var HOOK_NAME3 = "npm-ci-symlink-guard";
var CLEAN_INSTALL = /* @__PURE__ */ new Set([
	"ci",
	"clean-install",
	"ic",
	"install-clean",
	"isntall-clean",
	"cit",
	"clean-install-test",
	"sit",
	// Spellings npm also resolves to those commands (checked against npm's own help output).
	"install-ci-test",
	"install-ci",
	"install-cl",
	"isntall-c",
	"clean-install-t",
	"cleanInstall",
	"installClean",
	"isntallClean",
	"installCiTest",
	"cleanInstallTest"
]);
var DEFAULT_DEPS = { isSymlink: isSymlinkPath, listSubdirs, realpath: realpathPath, isDirectory: isDirPath };
var VALUE_FLAGS = /* @__PURE__ */ new Set([
	"--loglevel",
	"--workspace",
	"-w",
	"--userconfig",
	"--globalconfig",
	"--cache",
	"--registry",
	"--tag",
	"--otp",
	"--include",
	"--omit",
	"--before",
	"--install-strategy",
	"--scope"
]);
var PREFIX_FLAGS = /* @__PURE__ */ new Set(["--prefix", "-C"]);
var WRAPPERS = /* @__PURE__ */ new Set(["env", "time", "command", "exec", "nohup", "nice", "sudo", "doas", "timeout", "npx", "xargs", "setsid", "builtin"]);
var WRAPPER_VALUE_OPTIONS = {
	nice: /* @__PURE__ */ new Set(["-n", "--adjustment"]),
	sudo: /* @__PURE__ */ new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"]),
	doas: /* @__PURE__ */ new Set(["-u", "-C"]),
	env: /* @__PURE__ */ new Set(["-u", "--unset", "-S", "--split-string"]),
	timeout: /* @__PURE__ */ new Set(["-s", "--signal", "-k", "--kill-after"]),
	xargs: /* @__PURE__ */ new Set(["-n", "-I", "-L", "-P", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--max-lines", "--delimiter", "--arg-file"]),
	npx: /* @__PURE__ */ new Set(["-p", "--package"])
};
var SHELL_NAMES = /* @__PURE__ */ new Set(["bash", "sh", "zsh", "dash", "ksh"]);
var CD_OPTIONS = /* @__PURE__ */ new Set(["-L", "-P", "-e", "-@", "--"]);
var DECLARE_WORDS = /* @__PURE__ */ new Set(["export", "declare", "typeset", "readonly", "local"]);
var DYNAMIC = "";
function baseName(word) {
	return word.slice(word.lastIndexOf("/") + 1);
}
function isDynamicWord(word) {
	return word.includes(DYNAMIC) || /[$`]/.test(word);
}
var SHELL_KEYWORDS = /* @__PURE__ */ new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "}", "esac", "fi", "done"]);
var SHELLS4 = "bash|sh|zsh|dash|ksh";
function shellWord(word) {
	return word.replace(/\\\n/g, "").replace(/\\(.)/g, "$1").replace(/["']/g, "");
}
var ANSI_C_SIMPLE = {
	a: "\x07",
	b: "\b",
	e: "\x1B",
	E: "\x1B",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "	",
	v: "\v",
	"\\": "\\",
	"'": "'",
	'"': '"',
	"?": "?"
};
function readAnsiC(text, start) {
	let out = "";
	let i = start;
	while (i < text.length && text[i] !== "'") {
		const c = text[i];
		const n = text[i + 1];
		if (c !== "\\" || n === void 0) {
			out += c;
			i++;
		} else if (n in ANSI_C_SIMPLE) {
			out += ANSI_C_SIMPLE[n];
			i += 2;
		} else if (n === "x" || n === "u" || n === "U") {
			const max = n === "x" ? 2 : n === "u" ? 4 : 8;
			const digits = /^[0-9a-fA-F]+/.exec(text.slice(i + 2, i + 2 + max))?.[0] ?? "";
			const code = digits === "" ? -1 : parseInt(digits, 16);
			out += code >= 0 && code <= 1114111 ? String.fromCodePoint(code) : `\\${n}${digits}`;
			i += 2 + digits.length;
		} else if (n >= "0" && n <= "7") {
			const digits = /^[0-7]{1,3}/.exec(text.slice(i + 1, i + 4))?.[0] ?? n;
			out += String.fromCharCode(parseInt(digits, 8) & 255);
			i += 1 + digits.length;
		} else if (n === "c" && i + 2 < text.length) {
			out += String.fromCharCode(text.charCodeAt(i + 2) & 31);
			i += 3;
		} else {
			out += `\\${n}`;
			i += 2;
		}
	}
	return { value: out, end: i < text.length ? i + 1 : i };
}
function readWord(text, start, stops) {
	let cur = "";
	let i = start;
	let hasExpand = false;
	let splits = false;
	let braceQuoted = false;
	let braceBare = false;
	let braceInnerQuoted = false;
	let bareDepth = 0;
	let paramDepth = 0;
	while (i < text.length) {
		const c = text[i];
		if (/\s/.test(c) || c === "<" || c === ">" || stops.includes(c)) break;
		if (c === "'") {
			const end = text.indexOf("'", i + 1);
			const inner = end === -1 ? text.slice(i + 1) : text.slice(i + 1, end);
			if (/[{}]/.test(inner)) braceQuoted = true;
			if (bareDepth > 0) braceInnerQuoted = true;
			cur += inner;
			i = end === -1 ? text.length : end + 1;
		} else if (c === '"') {
			i++;
			if (bareDepth > 0) braceInnerQuoted = true;
			while (i < text.length && text[i] !== '"') {
				if (text[i] === "\\" && i + 1 < text.length && DQ_ESCAPABLE.includes(text[i + 1])) {
					if (text[i + 1] !== "\n") cur += text[i + 1];
					i += 2;
				} else {
					if (text[i] === "$" || text[i] === "`") hasExpand = true;
					if (text[i] === "{" || text[i] === "}") braceQuoted = true;
					cur += text[i++];
				}
			}
			i++;
		} else if (c === "$" && text[i + 1] === "'") {
			const ansi2 = readAnsiC(text, i + 2);
			if (/[{}]/.test(ansi2.value)) braceQuoted = true;
			if (bareDepth > 0) braceInnerQuoted = true;
			cur += ansi2.value;
			i = ansi2.end;
		} else if (c === "$" && text[i + 1] === '"') {
			i++;
		} else if (c === "\\" && i + 1 < text.length) {
			if (text[i + 1] !== "\n") cur += text[i + 1];
			if (text[i + 1] === "{" || text[i + 1] === "}") braceQuoted = true;
			if (bareDepth > 0) braceInnerQuoted = true;
			i += 2;
		} else {
			if (c === "$" || c === "`") {
				hasExpand = true;
				splits = true;
			}
			if (c === "{" && text[i - 1] === "$") paramDepth++;
			else if (c === "{") {
				braceBare = true;
				bareDepth++;
			} else if (c === "}" && paramDepth > 0) paramDepth--;
			else if (c === "}") {
				braceBare = true;
				bareDepth = Math.max(0, bareDepth - 1);
			}
			cur += c;
			i++;
		}
	}
	return { value: cur, end: i, hasExpand, splits, quotedBrace: braceQuoted && !braceBare, braceMixed: braceQuoted && braceBare, braceInnerQuoted };
}
var IFS_BLANK = /\$\{IFS(?:[#%][^}]*)?\}|\$\{IFS\/{1,2}[^}/]*\/?\}|\$\{IFS:[0-9][^}]*\}|\$IFS\$\d|\$IFS(?![A-Za-z0-9_])/g;
var IFS_SENT = "";
function ifsVariants(word) {
	const out = /* @__PURE__ */ new Set([word.replaceAll(IFS_SENT, "")]);
	for (const piece of word.split(IFS_SENT)) if (piece !== "") out.add(piece);
	return [...out];
}
var DQ_ESCAPABLE = '$`"\\\n';
function shellWords(segment) {
	const words = [];
	let i = 0;
	let lastEnd = -1;
	let lastStart = -1;
	let dropNext = false;
	while (i < segment.length) {
		const c = segment[i];
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (c === "&" && segment[i + 1] === ">") {
			i++;
			while (i < segment.length && (segment[i] === "<" || segment[i] === ">")) i++;
			dropNext = true;
			continue;
		}
		if (c === "<" || c === ">") {
			if (lastEnd === i && lastStart !== -1 && /^\d/.test(segment[lastStart]) && /^\d+$/.test(words[words.length - 1]?.value ?? "")) {
				words.pop();
			}
			while (i < segment.length && (segment[i] === "<" || segment[i] === ">")) i++;
			dropNext = true;
			continue;
		}
		const wStart = i;
		const word = readWord(segment, i, "");
		i = word.end;
		if (dropNext) dropNext = false;
		else {
			words.push({ value: word.value, hasExpand: word.hasExpand, splits: word.splits, quotedBrace: word.quotedBrace, braceMixed: word.braceMixed, braceInnerQuoted: word.braceInnerQuoted });
			lastEnd = i;
			lastStart = wStart;
		}
	}
	return words;
}
function lexCommands(text) {
	const commands = [];
	let words = [];
	let i = 0;
	let lastEnd = -1;
	let lastStart = -1;
	let dropNext = false;
	const endCommand = () => {
		if (words.length > 0) commands.push(words);
		words = [];
	};
	while (i < text.length) {
		const c = text[i];
		if (c === " " || c === "	") {
			i++;
		} else if (c === "\n" || c === ";" || c === "|" || c === "(" || c === ")" || // `&` separates commands, but the `&` of `>&`, `<&` and `&>` is part of a redirection (row 17, #58).
		c === "&" && text[i - 1] !== "<" && text[i - 1] !== ">" && text[i + 1] !== ">") {
			endCommand();
			dropNext = false;
			i++;
		} else if (c === "<" || c === ">") {
			if (lastEnd === i && lastStart !== -1 && /^\d/.test(text[lastStart]) && /^\d+$/.test(words[words.length - 1] ?? "")) {
				words.pop();
			}
			while (i < text.length && (text[i] === "<" || text[i] === ">")) i++;
			dropNext = true;
		} else if (c === "&") {
			i++;
		} else {
			const wStart = i;
			const word = readWord(text, i, ";&|()\n");
			i = word.end > i ? word.end : i + 1;
			if (dropNext) dropNext = false;
			else {
				words.push(word.value);
				lastEnd = i;
				lastStart = wStart;
			}
		}
	}
	endCommand();
	return commands;
}
var BRACE_MAX = 256;
var BRACE_MAX_WORD = 512;
function braceExpand(word) {
	if (!word.includes("{") || word.length > BRACE_MAX_WORD) return [word];
	const out = [];
	const expand = (text) => {
		for (let open = text.indexOf("{"); open !== -1; open = text.indexOf("{", open + 1)) {
			if (open > 0 && text[open - 1] === "$") continue;
			let depth = 0;
			const commas = [];
			let close = -1;
			for (let j = open; j < text.length; j++) {
				if (text[j] === "{") depth++;
				else if (text[j] === "}") {
					depth--;
					if (depth === 0) {
						close = j;
						break;
					}
				} else if (text[j] === "," && depth === 1) commas.push(j);
			}
			if (close === -1 || commas.length === 0) continue;
			const cuts = [open, ...commas, close];
			for (let k = 0; k < cuts.length - 1; k++) {
				const piece = text.slice(cuts[k] + 1, cuts[k + 1]);
				if (!expand(text.slice(0, open) + piece + text.slice(close + 1))) return false;
			}
			return true;
		}
		if (out.length >= BRACE_MAX) return false;
		out.push(text);
		return true;
	};
	return expand(word) ? out : [DYNAMIC];
}
function braceExpandAlt(word) {
	const open = word.indexOf("{");
	if (open === -1) return [word];
	const out = /* @__PURE__ */ new Set();
	for (let close = word.indexOf("}", open + 1); close !== -1; close = word.indexOf("}", close + 1)) {
		const inner = word.slice(open + 1, close);
		if (!inner.includes(",")) continue;
		for (const piece of inner.split(",")) out.add(word.slice(0, open) + piece + word.slice(close + 1));
	}
	if (out.size === 0) return [word];
	return [...out];
}
var BRACE_QUOTED_COMMA_MAX = 8;
function braceExpandQuotedCommas(word) {
	const out = /* @__PURE__ */ new Set([word]);
	const commas = [];
	let depth = 0;
	for (let i = 0; i < word.length; i++) {
		if (word[i] === "{") depth++;
		else if (word[i] === "}") depth = Math.max(0, depth - 1);
		else if (word[i] === "," && depth > 0) commas.push(i);
	}
	if (commas.length === 0 || commas.length > BRACE_QUOTED_COMMA_MAX) return [word, ...braceExpand(word), ...braceExpandAlt(word)];
	for (let mask = 0; mask < 1 << commas.length; mask++) {
		const chars = word.split("");
		for (let k = 0; k < commas.length; k++) if ((mask & 1 << k) === 0) chars[commas[k]] = "\x07";
		for (const e of braceExpand(chars.join(""))) out.add(e.replaceAll("\x07", ","));
	}
	return [...out];
}
var VAR_VALUE_MAX = 4096;
var NAMEREF = "";
function expandVars(word, vars, maybeUnset) {
	if (!word.includes("$")) return word;
	const lookupVar = (name, depth = 0) => {
		const value = vars.get(name);
		if (typeof value !== "string") return void 0;
		if (!value.startsWith(NAMEREF)) return value;
		return depth < 8 ? lookupVar(value.slice(NAMEREF.length), depth + 1) ?? "" : "";
	};
	const isUnknown = (n, depth = 0) => {
		const v = vars.get(n);
		if (v === null) return true;
		if (typeof v === "string" && v.startsWith(NAMEREF)) return depth < 8 && isUnknown(v.slice(NAMEREF.length), depth + 1);
		return false;
	};
	return word.replace(
		/\$\{(\w+)(:?[-+])([^}]*)\}|\$\{(\w+)\}|\$(\w+)/g,
		(whole, n1, op, arg, n2, n3) => {
			const name = n1 ?? n2 ?? n3 ?? "";
			const value = lookupVar(name);
			if (op !== void 0) {
				if (isUnknown(name) || maybeUnset?.has(name) === true) {
					if (op === "+" || op === ":+") return `${DYNAMIC}${DYNAMIC}${arg ?? ""}`;
					return `${DYNAMIC}${name}${DYNAMIC}${arg ?? ""}`;
				}
				const nonEmpty = value !== void 0 && value !== "";
				if (op === "-" || op === ":-") return value !== void 0 && (op === "-" || nonEmpty) ? value : arg ?? "";
				return nonEmpty || op === "+" && value !== void 0 ? arg ?? "" : "";
			}
			if (maybeUnset?.has(name) === true) return whole;
			return value !== void 0 ? value : whole;
		}
	);
}
function assignmentsOf(words) {
	const isAssign = (w) => /^[A-Za-z_]\w*=/.test(w);
	let rest = words;
	if (words.length > 0 && DECLARE_WORDS.has(words[0])) {
		rest = words.slice(1).filter((w) => !w.startsWith("-"));
	} else if (words.length === 0 || !words.every(isAssign)) {
		return null;
	}
	return rest.filter(isAssign).map((w) => [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)]);
}
function setVar(vars, all, name, value) {
	const tooLong = value.length > VAR_VALUE_MAX;
	vars.set(name, tooLong || value.includes(DYNAMIC) ? null : value);
	let held = all.get(name);
	if (held === void 0) {
		held = /* @__PURE__ */ new Set();
		all.set(name, held);
	}
	if (!tooLong) held.add(value);
}
function cutAtComment(segment) {
	let quote = null;
	let wordStart = true;
	for (let i = 0; i < segment.length; i++) {
		const c = segment[i];
		if (quote === "'") {
			if (c === "'") quote = null;
			wordStart = false;
		} else if (c === "\\") {
			i++;
			wordStart = false;
		} else if (quote === '"') {
			if (c === '"') quote = null;
			wordStart = false;
		} else if (c === "'" || c === '"') {
			quote = c;
			wordStart = false;
		} else if (/[ \t;&|()]/.test(c)) {
			wordStart = true;
		} else if (c === "#") {
			if (wordStart) return segment.slice(0, i);
			wordStart = false;
		} else {
			wordStart = false;
		}
	}
	return segment;
}
function splitTopLevel(text) {
	const segments2 = [];
	let cur = "";
	let i = 0;
	let conditional = false;
	let wordStart = true;
	let blockDepth = 0;
	let inCase = false;
	let elifPending = false;
	const emit = (seg, cond) => {
		const kw = /^\s*(\w+)/.exec(seg)?.[1] ?? "";
		const bodyKw = kw === "then" || kw === "else" || kw === "elif" || kw === "do";
		segments2.push({ text: seg, conditional: cond || blockDepth > 0 || inCase || bodyKw });
		if (kw === "then") {
			if (elifPending) elifPending = false;
			else blockDepth++;
		} else if (kw === "elif") elifPending = true;
		else if (kw === "do") blockDepth++;
		else if (kw === "fi" || kw === "done") {
			blockDepth = Math.max(0, blockDepth - 1);
			elifPending = false;
		} else if (kw === "case") inCase = true;
		else if (kw === "esac") inCase = false;
	};
	while (i < text.length) {
		const c = text[i];
		if (c === "'") {
			const end = text.indexOf("'", i + 1);
			if (end === -1) {
				cur += text.slice(i);
				break;
			}
			cur += text.slice(i, end + 1);
			i = end + 1;
			wordStart = false;
		} else if (c === '"') {
			const start = i;
			i++;
			while (i < text.length && text[i] !== '"') {
				if (text[i] === "\\" && i + 1 < text.length && DQ_ESCAPABLE.includes(text[i + 1])) i++;
				i++;
			}
			if (i < text.length) i++;
			cur += text.slice(start, i);
			wordStart = false;
		} else if (c === "$" && text[i + 1] === "'") {
			const ansi2 = readAnsiC(text, i + 2);
			cur += text.slice(i, ansi2.end);
			i = ansi2.end;
			wordStart = false;
		} else if (c === "$" && text[i + 1] === "{") {
			let depth = 1;
			let j = i + 2;
			while (j < text.length && depth > 0) {
				if (text[j] === "$" && text[j + 1] === "{") {
					depth++;
					j++;
				} else if (text[j] === "}") depth--;
				else if (text[j] === "'") {
					const q = text.indexOf("'", j + 1);
					j = q === -1 ? text.length : q;
				} else if (text[j] === '"') {
					j++;
					while (j < text.length && text[j] !== '"') {
						if (text[j] === "\\" && j + 1 < text.length && DQ_ESCAPABLE.includes(text[j + 1])) j++;
						j++;
					}
				} else if (text[j] === "\\" && j + 1 < text.length) {
					j++;
				}
				j++;
			}
			cur += text.slice(i, j);
			i = j;
			wordStart = false;
		} else if (c === "\\" && i + 1 < text.length) {
			cur += text.slice(i, i + 2);
			i += 2;
			wordStart = false;
		} else if (c === "#" && wordStart) {
			while (i < text.length && text[i] !== "\n") i++;
		} else if (c === ";" || c === "\n" || c === "|" || c === "&" && text[i - 1] !== "<" && text[i - 1] !== ">" && text[i + 1] !== ">") {
			emit(cur, conditional);
			cur = "";
			conditional = c === "|" || c === "&";
			if ((c === "|" || c === "&") && text[i + 1] === c) i++;
			i++;
			wordStart = true;
		} else {
			wordStart = /[ \t()]/.test(c);
			cur += c;
			i++;
		}
	}
	emit(cur, conditional);
	return segments2;
}
var FUNCTION_HEADER = /^(?:function\s+[A-Za-z_][\w.:+-]*(?:\s*\(\s*\))?|[A-Za-z_][\w.:+-]*\s*\(\s*\))\s*/;
var CD_SEGMENT = /^(?:[A-Za-z_]\w*=\S+\s+)*(?:(?:builtin|command)\s+)*(?:cd|pushd)(?:\s|$)/;
function stripShellGrammar(segment) {
	let s = segment.trim();
	for (let prev = ""; prev !== s; ) {
		prev = s;
		s = s.replace(/^case\s+\S+\s+in(\s+|$)/, "");
		s = s.replace(/^\(?[^\s()]+\)(\s+|$)/, "");
		const first = /^(\S+)(\s+|$)/.exec(s);
		if (first && SHELL_KEYWORDS.has(first[1])) s = s.slice(first[0].length);
		s = s.trim();
	}
	return s;
}
function expandHome(dir, home) {
	if (home && (dir === "~" || dir.startsWith("~/"))) return home + dir.slice(1);
	return dir;
}
var PARSE_MAX_SPANS = 4e3;
var PARSE_MAX_CHARS = 2e5;
var PARSE_MAX_WORK = 2e6;
var PARSE_MAX_UNCLOSED = 64;
var PARSE_MAX_READ_WORK = 2e6;
var ParseBudgetExceeded = class extends Error {
};
function closeOfParen(text, open) {
	let depth = 0;
	let i = open;
	while (i < text.length) {
		const c = text[i];
		if (c === "\\") {
			i += 2;
		} else if (c === "'") {
			const end = text.indexOf("'", i + 1);
			if (end === -1) return -1;
			i = end + 1;
		} else if (c === '"') {
			i++;
			while (i < text.length && text[i] !== '"') {
				if (text[i] === "\\") {
					i += 2;
				} else if (text[i] === "$" && text[i + 1] === "(") {
					const end = closeOfParen(text, i + 1);
					if (end === -1) return -1;
					i = end;
				} else if (text[i] === "`") {
					const end = closeOfBacktick(text, i);
					if (end === -1) return -1;
					i = end;
				} else {
					i++;
				}
			}
			if (i >= text.length) return -1;
			i++;
		} else if (c === "`") {
			const end = closeOfBacktick(text, i);
			if (end === -1) return -1;
			i = end;
		} else if (c === "(") {
			depth++;
			i++;
		} else if (c === ")") {
			depth--;
			i++;
			if (depth === 0) return i;
		} else {
			i++;
		}
	}
	return -1;
}
function closeOfBacktick(text, open) {
	let i = open + 1;
	while (i < text.length) {
		if (text[i] === "\\") i += 2;
		else if (text[i] === "`") return i + 1;
		else i++;
	}
	return -1;
}
function substitutionSpans(text, skipComments = false, quotesLiteral = false) {
	const spans = [];
	let inDouble = false;
	let i = 0;
	let unclosed = 0;
	const stepOverUnclosed = () => {
		if (++unclosed > PARSE_MAX_UNCLOSED) throw new ParseBudgetExceeded();
	};
	while (i < text.length) {
		const c = text[i];
		if (c === "\\") {
			i += 2;
		} else if (skipComments && c === "#" && !inDouble && (i === 0 || /[\s;&|()]/.test(text[i - 1] ?? ""))) {
			const end = text.indexOf("\n", i + 1);
			i = end === -1 ? text.length : end + 1;
		} else if (c === "'" && !inDouble && !quotesLiteral) {
			const end = text.indexOf("'", i + 1);
			i = end === -1 ? i + 1 : end + 1;
		} else if (c === '"' && !quotesLiteral) {
			inDouble = !inDouble;
			i++;
		} else if ((c === "$" || (c === "<" || c === ">") && !inDouble) && text[i + 1] === "(") {
			const end = closeOfParen(text, i + 1);
			if (end === -1) {
				stepOverUnclosed();
				i += 2;
				continue;
			}
			spans.push({ start: i, end, inner: text.slice(i + 2, end - 1) });
			i = end;
		} else if (c === "`") {
			const end = closeOfBacktick(text, i);
			if (end === -1) {
				stepOverUnclosed();
				i++;
				continue;
			}
			spans.push({ start: i, end, inner: text.slice(i + 1, end - 1) });
			i = end;
		} else {
			i++;
		}
	}
	return spans;
}
function blankSubstitutions(command, skipComments = false, quotesLiteral = false) {
	let out = "";
	let last = 0;
	for (const span of substitutionSpans(command, skipComments, quotesLiteral)) {
		out += `${command.slice(last, span.start)}${DYNAMIC}`;
		last = span.end;
	}
	return out + command.slice(last);
}
function resolveDir(base, dir, home) {
	const expanded = expandHome(dir, home);
	return isAbsolute(expanded) ? expanded : resolve3(base, expanded);
}
function nestedShellBodies(command) {
	const bodies = [];
	const re = new RegExp(`(?:^|[^\\w/-])(?:${SHELLS4})((?:\\s+-[a-zA-Z]+)*?)\\s+-[a-zA-Z]*c\\s+(?:"([^"]*)"|'([^']*)'|(\\S+))`, "g");
	for (const m of command.matchAll(re)) bodies.push(m[2] ?? m[3] ?? m[4] ?? "");
	return bodies;
}
function nestedScripts(text) {
	const scripts = [];
	for (const words of lexCommands(text)) {
		let sawEval = false;
		let sawNpm = false;
		for (let k = 0; k < words.length; k++) {
			const name = baseName(words[k]);
			if (SHELL_NAMES.has(name)) {
				const last = Math.min(words.length, k + 1 + SHELL_OPTIONS_MAX);
				let flag = -1;
				for (let j = k + 1; j < last; j++) {
					if (SHELL_C_FLAG.test(words[j])) {
						flag = j;
						break;
					}
				}
				if (flag === -1) continue;
				const at = words[flag + 1] === "--" ? flag + 2 : flag + 1;
				if (at < words.length) scripts.push(words[at]);
			} else if (name === "eval") {
				if (!sawEval && k + 1 < words.length) scripts.push(words.slice(k + 1).join(" "));
				sawEval = true;
			} else if (name === "npm" || name === "npx") {
				if (sawNpm) continue;
				sawNpm = true;
				const rest = words.slice(k + 1);
				const subcommand = rest.find((w) => !w.startsWith("-"));
				if (name === "npm" && subcommand !== "exec" && subcommand !== "x") continue;
				const dashes = rest.indexOf("--");
				if (dashes !== -1 && dashes + 1 < rest.length) scripts.push(rest.slice(dashes + 1).join(" "));
				const call = rest.findIndex((w) => w === "-c" || w === "--call" || w.startsWith("--call="));
				if (call !== -1) {
					const script = rest[call].startsWith("--call=") ? rest[call].slice("--call=".length) : rest[call + 1];
					if (script !== void 0) scripts.push(script);
				}
			}
		}
	}
	return scripts;
}
var SHELL_C_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;
var SHELL_OPTIONS_MAX = 12;
var HEREDOC_OPERATOR = /(?<!<)<<(-?)\s*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([\w.-]+))/g;
var HEREDOC_RAW = "";
function splitHeredocs(text) {
	if (!text.includes("<<")) return { rest: text, bodies: [] };
	const keep = [];
	const bodies = [];
	const pending = [];
	let body = [];
	for (const line of text.split("\n")) {
		if (pending.length > 0) {
			const { delimiter, stripTabs } = pending[0];
			if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) {
				const done = pending.shift();
				bodies.push((done.expand ? HEREDOC_RAW : "") + body.join("\n"));
				body = [];
			} else {
				body.push(line);
			}
			continue;
		}
		keep.push(line);
		for (const m of line.matchAll(HEREDOC_OPERATOR)) {
			pending.push({ delimiter: m[2] ?? m[3] ?? m[4] ?? "", stripTabs: m[1] === "-", expand: m[2] === void 0 && m[3] === void 0 });
		}
	}
	if (pending.length > 0 && body.length > 0) bodies.push((pending[0].expand ? HEREDOC_RAW : "") + body.join("\n"));
	return { rest: keep.join("\n"), bodies };
}
function substitutionBodies2(command, quotesLiteral = false) {
	const bodies = /* @__PURE__ */ new Set();
	const walked = /* @__PURE__ */ new Set();
	const stack = [command];
	let work = 0;
	while (stack.length > 0) {
		const text = stack.pop();
		work += text.length;
		if (work > PARSE_MAX_WORK) throw new ParseBudgetExceeded();
		for (const skip of [false, true]) {
			for (const span of substitutionSpans(text, skip, quotesLiteral)) {
				if (walked.has(span.inner)) continue;
				if (walked.size >= PARSE_MAX_SPANS) throw new ParseBudgetExceeded();
				walked.add(span.inner);
				bodies.add(blankSubstitutions(span.inner));
				stack.push(span.inner);
			}
		}
	}
	return [...bodies];
}
function npmCiCandidateDirs(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	const scans = readingsOf(command).map((text) => scan2(text, cwd, home, realpath, isDirectory));
	if (!scans.some((s) => s.targets.length > 0)) return [];
	const dirs = /* @__PURE__ */ new Set([cwd]);
	for (const s of scans) {
		for (const d of s.seen) dirs.add(d);
		for (const t of s.targets) dirs.add(t);
	}
	return [...dirs];
}
function readingsOf(command) {
	if (lastReadings?.command === command) return lastReadings.readings;
	const readings = readAllWays(command);
	lastReadings = { command, readings };
	return readings;
}
var lastReadings;
var MAY_BE_DYNAMIC = /[$`{]/;
function readAllWays(command) {
	if (command.length > PARSE_MAX_CHARS) throw new ParseBudgetExceeded();
	const readings = [];
	const stack = [command];
	const queued = new Set(stack);
	let scripts = 0;
	let work = 0;
	const enqueue = (next, parent) => {
		if (next.length >= parent.length || queued.has(next)) return;
		queued.add(next);
		if (++scripts > PARSE_MAX_SPANS) throw new ParseBudgetExceeded();
		stack.push(next);
	};
	while (stack.length > 0) {
		const marked = stack.pop();
		const quotesLiteral = marked.startsWith(HEREDOC_RAW);
		const text = quotesLiteral ? marked.slice(HEREDOC_RAW.length) : marked;
		work += text.length;
		if (work > PARSE_MAX_READ_WORK) throw new ParseBudgetExceeded();
		const bodies = substitutionBodies2(text, quotesLiteral);
		readings.push(
			blankSubstitutions(text, false, quotesLiteral),
			blankSubstitutions(text, true, quotesLiteral),
			text,
			...bodies
		);
		for (const body of nestedShellBodies(text)) enqueue(body, text);
		for (const source of [text, ...bodies]) {
			for (const script of nestedScripts(source)) enqueue(script, text);
		}
		enqueue(text.replace(/\\\n/g, ""), text);
		const heredocs = splitHeredocs(text);
		if (heredocs.bodies.length > 0) {
			enqueue(heredocs.rest, text);
			for (const body of heredocs.bodies) enqueue(body, text);
		}
	}
	return readings;
}
function npmCiMentionDirs(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	const words = shellWord(command).split(/[\s;&|()`]+/).filter(Boolean);
	const npmAt = words.findIndex((w) => baseName(w) === "npm");
	const mentioned = npmAt !== -1 && words.slice(npmAt + 1).some((w) => CLEAN_INSTALL.has(w));
	if (!mentioned && !MAY_BE_DYNAMIC.test(command)) return [];
	const scans = readingsOf(command).map((text) => scan2(text, cwd, home, realpath, isDirectory));
	if (!mentioned && !scans.some((s) => s.dynamic)) return [];
	const dirs = /* @__PURE__ */ new Set([cwd]);
	for (const s of scans) for (const d of s.seen) dirs.add(d);
	return [...dirs];
}
function scan2(command, cwd, home, realpath, isDirectory) {
	const seen = [cwd];
	const targets = [];
	const cdArgs = [];
	let dynamic = false;
	let dirShaky = false;
	let unsupported = false;
	let varsNow = /* @__PURE__ */ new Map();
	const varsForExpand = () => {
		if (varsNow.has("HOME") && varsNow.has("IFS")) return varsNow;
		const m = new Map(varsNow);
		if (!m.has("HOME")) m.set("HOME", home);
		if (!m.has("IFS")) m.set("IFS", " 	\n");
		return m;
	};
	const varsAll = /* @__PURE__ */ new Map();
	const maybeUnset = /* @__PURE__ */ new Set();
	let dir = cwd;
	const dirstack = [];
	let physicalMode = false;
	const saved = [];
	const dynamicCandidates = (v) => {
		if (!v.includes(DYNAMIC)) return null;
		const parts = v.split(DYNAMIC);
		if (parts.length < 3 || parts[0] !== "") return null;
		const out = [];
		if (parts[1] !== "") out.push(...varsAll.get(parts[1]) ?? []);
		for (const a of parts.slice(2)) if (a !== "") out.push(a);
		return out;
	};
	let tildeHomes = /* @__PURE__ */ new Set([home]);
	const TILDE_HOME_MAX = 8;
	const refreshTildeHomes = () => {
		const homeVar = varsNow.get("HOME");
		tildeHomes = /* @__PURE__ */ new Set();
		if (homeVar === void 0 || maybeUnset.has("HOME")) tildeHomes.add(home);
		if (typeof homeVar === "string" && homeVar !== "" && !homeVar.includes(DYNAMIC)) tildeHomes.add(homeVar);
		else {
			for (const c of dynamicCandidates(homeVar ?? "") ?? []) tildeHomes.add(c);
			if (homeVar === null) for (const c of varsAll.get("HOME") ?? []) tildeHomes.add(c);
		}
		if (tildeHomes.size === 0) tildeHomes.add(home);
		if (tildeHomes.size > TILDE_HOME_MAX) {
			dirShaky = true;
			tildeHomes = new Set([...tildeHomes].slice(0, TILDE_HOME_MAX));
		}
	};
	const tildeHome = () => tildeHomes.values().next().value ?? home;
	const probeDir = (base, v) => {
		const cands = dynamicCandidates(v);
		if (cands !== null) dirShaky = true;
		if (v.includes(IFS_SENT)) {
			dirShaky = true;
			unsupported = true;
		}
		if (cands === null && /[$`]/.test(v)) dirShaky = true;
		for (const c of cands ?? [v]) {
			cdArgs.push(c);
			for (const h of c.includes("~") ? tildeHomes : [tildeHome()]) seen.push(resolveDir(base, c, h));
		}
	};
	const resolveOp = (base, op) => {
		const r = resolveDir(base, op, tildeHome());
		if (op.includes("~") && tildeHomes.size > 1) {
			dirShaky = true;
			for (const h of tildeHomes) seen.push(resolveDir(base, op, h));
		}
		return r;
	};
	for (const rawSeg of splitTopLevel(command)) {
		let segment = rawSeg.text.trim().replace(FUNCTION_HEADER, "");
		const opens = /^\(+/.exec(segment)?.[0].length ?? 0;
		segment = segment.slice(opens).trim();
		let closes = 0;
		while (closes < segment.length && segment[segment.length - 1 - closes] === ")") closes++;
		segment = segment.slice(0, segment.length - closes).trim();
		for (let n = 0; n < opens; n++) {
			saved.push({ dir, vars: varsNow, dirstack: [...dirstack] });
			varsNow = new Map(varsNow);
		}
		refreshTildeHomes();
		const restore = () => {
			for (let n = 0; n < closes; n++) {
				const s = saved.pop();
				if (s !== void 0) {
					dir = s.dir;
					varsNow = s.vars;
					dirstack.length = 0;
					dirstack.push(...s.dirstack);
				}
			}
		};
		segment = stripShellGrammar(segment).replace(IFS_BLANK, IFS_SENT);
		if (CD_SEGMENT.test(segment)) segment = cutAtComment(segment);
		const rawWords = shellWords(segment);
		const assigned = assignmentsOf(rawWords.map((w) => w.value));
		if (assigned !== null) {
			const isNameref = rawWords.length > 0 && DECLARE_WORDS.has(rawWords[0].value) && rawWords.slice(1).some((w) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(w.value));
			for (const [name, value] of assigned) {
				const expanded = expandVars(value, varsForExpand(), maybeUnset);
				const values = expanded.includes("~") ? [...tildeHomes].map((h) => expanded.replace(/(^|:)~(?=\/|$)/g, `$1${h}`)) : [expanded];
				if (values.length > TILDE_HOME_MAX) {
					dirShaky = true;
					values.length = TILDE_HOME_MAX;
				}
				const distinct = [...new Set(values)];
				for (const v of distinct) {
					setVar(varsNow, varsAll, name, isNameref && /^[A-Za-z_]\w*$/.test(v) ? NAMEREF + v : v);
				}
				if (distinct.length > 1) varsNow.set(name, null);
				if (rawSeg.conditional) maybeUnset.add(name);
				else maybeUnset.delete(name);
				if (name === "HOME") refreshTildeHomes();
			}
			restore();
			continue;
		}
		const ifsValue = varsNow.get("IFS");
		const ifs = typeof ifsValue === "string" ? ifsValue : " 	\n";
		const ifsSplit = new RegExp(`[${ifs.replace(/[\\\-\]^[]/g, "\\$&")}]+`);
		const wordsAll = rawWords.flatMap((w) => {
			const ex = w.hasExpand ? expandVars(w.value, varsForExpand(), maybeUnset) : w.value;
			const pieces = !w.splits ? [ex] : ex === "" ? [] : ifs === "" ? [ex] : ex.split(ifsSplit).filter(Boolean);
			return pieces.flatMap((p) => {
				if (w.braceInnerQuoted) {
					dirShaky = true;
					unsupported = true;
				}
				const parts = w.quotedBrace ? [p] : w.braceInnerQuoted ? [.../* @__PURE__ */ new Set([...braceExpandQuotedCommas(p), ...braceExpandAlt(p)])] : w.braceMixed ? [.../* @__PURE__ */ new Set([p, ...braceExpand(p), ...braceExpandAlt(p)])] : braceExpand(p);
				return parts.length === 1 && parts[0] === p ? parts : parts.filter((x) => x !== "");
			});
		});
		const words = wordsAll.filter((w) => w.replaceAll(IFS_SENT, "") !== "");
		let cdIdx = 0;
		while (cdIdx < words.length && /^\w+=/.test(words[cdIdx])) cdIdx++;
		while (cdIdx < words.length && (words[cdIdx] === "builtin" || words[cdIdx] === "command")) cdIdx++;
		if (cdIdx < words.length && words[cdIdx] === "time") {
			cdIdx++;
			while (cdIdx < words.length && words[cdIdx] === "-p") cdIdx++;
			while (cdIdx < words.length && (words[cdIdx] === "builtin" || words[cdIdx] === "command")) cdIdx++;
		}
		if (cdIdx < words.length && words[cdIdx].includes(IFS_SENT)) {
			dirShaky = true;
			unsupported = true;
			seen.push(dir);
			for (const s of dirstack) seen.push(s);
			const cmd = ifsVariants(words[cdIdx]).find((v) => v === "cd" || v === "pushd");
			if (cmd !== void 0) words[cdIdx] = cmd;
		}
		if (cdIdx < words.length && words[cdIdx] === "popd") {
			const popOps = words.slice(cdIdx + 1).filter((a) => !CD_OPTIONS.has(a));
			if (popOps.length === 0 && dirstack.length > 0) dir = dirstack.pop();
			else {
				dirShaky = true;
				if (popOps.length > 0) unsupported = true;
				for (const s of dirstack) seen.push(s);
			}
			seen.push(dir);
			restore();
			continue;
		}
		if (cdIdx < words.length && words[cdIdx] === "dirs") {
			dirShaky = true;
			const stackOps = words.slice(cdIdx + 1);
			const validOp = (a) => /^-[clpv]+$/.test(a) || /^[+-]\d+$/.test(a);
			if (!stackOps.every(validOp)) unsupported = true;
			else if (stackOps.some((a) => /^-[clpv]*c[clpv]*$/.test(a))) dirstack.length = 0;
			seen.push(dir);
			restore();
			continue;
		}
		if (cdIdx < words.length && words[cdIdx] === "set") {
			for (let i = cdIdx + 1; i < words.length; i++) {
				const a = words[i];
				if (/^-[a-zA-Z]+$/.test(a) && a.includes("P")) physicalMode = true;
				else if (/^\+[a-zA-Z]+$/.test(a) && a.includes("P")) physicalMode = false;
				else if (a === "-o" || a === "+o") {
					const name = i + 1 < words.length ? words[i + 1] : "";
					if (name === "physical") physicalMode = a === "-o";
					else if (name === "logical") physicalMode = a === "+o";
					i++;
				}
			}
			restore();
			continue;
		}
		if (cdIdx < words.length && (words[cdIdx] === "eval" || words[cdIdx] === "source" || words[cdIdx] === ".")) {
			dirShaky = true;
			unsupported = true;
			seen.push(dir);
			for (const s of dirstack) seen.push(s);
			restore();
			continue;
		}
		const runner = cdIdx < words.length ? words[cdIdx] : "";
		if (runner === "trap" || runner === "mapfile" || runner === "readarray" || runner === "coproc" || runner === "fc" || runner === "bind" || runner === "complete") {
			const ops = words.slice(cdIdx + 1);
			const optionCluster = (letters) => new RegExp(`^-[^- ]*[${letters}]`);
			const runsText = runner === "coproc" ? true : runner === "fc" ? !(ops.length > 0 && /^-[lnr]*l[lnr]*$/.test(ops[0]) && ops.slice(1).every((a) => /^-?\d+$/.test(a))) : runner === "trap" ? !(ops.length === 0 || /^-[pl]/.test(ops[0])) : runner === "mapfile" || runner === "readarray" ? ops.some((a) => optionCluster("C").test(a)) : runner === "bind" ? ops.some((a) => optionCluster("x").test(a)) : ops.some((a) => optionCluster("CF").test(a));
			if (runsText) {
				dirShaky = true;
				unsupported = true;
			}
			seen.push(dir);
			restore();
			continue;
		}
		const cdWord = cdIdx < words.length && (words[cdIdx] === "cd" || words[cdIdx] === "pushd");
		const afterCd = cdWord ? words.slice(cdIdx + 1) : [];
		let optEnd = 0;
		let optPhysical = false;
		let optInvalid = false;
		if (cdWord && words[cdIdx] === "cd") {
			let optHasE = false;
			while (optEnd < afterCd.length && afterCd[optEnd] !== "--" && /^-[a-zA-Z@]+$/.test(afterCd[optEnd])) {
				for (const ch of afterCd[optEnd].slice(1)) {
					if (ch === "L") optPhysical = false;
					else if (ch === "P") optPhysical = true;
					else if (ch === "e") optHasE = true;
					else if (ch !== "@") optInvalid = true;
				}
				optEnd++;
			}
			if (optHasE && !optPhysical) optInvalid = true;
		}
		if (words[cdIdx] === "pushd" && afterCd.some((a) => /^-/.test(a) && a !== "-n" && !/^-\d+$/.test(a))) optInvalid = true;
		if (optEnd < afterCd.length && afterCd[optEnd] === "--") optEnd++;
		const cdOperands = afterCd.slice(optEnd);
		const physical = optPhysical || physicalMode;
		if (cdOperands.some((a) => a.startsWith("-"))) dirShaky = true;
		if (cdWord) {
			const beforeCd = dir;
			if (optInvalid) {
				dirShaky = true;
				unsupported = true;
				seen.push(beforeCd);
				restore();
				continue;
			}
			let cdVars = varsNow;
			if (cdIdx > 0) {
				cdVars = new Map(varsNow);
				for (const a of words.slice(0, cdIdx)) {
					const m = /^(\w+)=(.*)$/s.exec(a);
					if (m !== null) cdVars.set(m[1], expandVars(m[2], varsForExpand(), maybeUnset));
				}
			}
			const cdHomeValue = cdVars.get("HOME");
			const cdHome = typeof cdHomeValue === "string" ? cdHomeValue : home;
			if (typeof cdHomeValue === "string" && cdHomeValue.includes(DYNAMIC)) probeDir(beforeCd, cdHomeValue);
			if (cdOperands.length !== 1 || /['"\\$`<>|#{}]/.test(segment)) dirShaky = true;
			if (cdOperands.some((a) => a.includes(IFS_SENT))) {
				dirShaky = true;
				unsupported = true;
				seen.push(beforeCd);
				for (const a of cdOperands) {
					for (const v of ifsVariants(a)) {
						cdArgs.push(v);
						seen.push(v === "" ? cdHome : resolveOp(beforeCd, v));
					}
				}
				restore();
				continue;
			}
			if (words[cdIdx] === "pushd" && cdOperands.some((a) => /^\+/.test(a) || /^-n$/.test(a) || /^-\d+$/.test(a))) {
				dirShaky = true;
				unsupported = true;
				seen.push(beforeCd);
				for (const s of dirstack) seen.push(s);
				for (const a of cdOperands.filter((x) => !x.startsWith("-") && !x.startsWith("+"))) seen.push(resolveOp(beforeCd, a));
				restore();
				continue;
			}
			if (cdOperands.length === 0) {
				if (words[cdIdx] === "cd") dir = cdHome;
				else if (dirstack.length > 0) {
					const top = dirstack.pop();
					dirstack.push(dir);
					dir = top;
				} else dirShaky = true;
				seen.push(dir);
				restore();
				continue;
			}
			if (cdOperands.length !== 1) {
				seen.push(beforeCd);
				seen.push(resolveOp(beforeCd, cdOperands.join(" ")));
				restore();
				continue;
			}
			const op = cdOperands[0];
			cdArgs.push(op);
			if (isDynamicWord(op) || op.includes("{")) {
				dirShaky = true;
				seen.push(beforeCd);
				seen.push(resolveOp(beforeCd, op));
				const dynParts = op.startsWith(DYNAMIC) ? op.slice(1).split(DYNAMIC) : null;
				const name = dynParts === null ? /^\$\{?(\w+)\}?$/.exec(op)?.[1] : dynParts[0] || void 0;
				if (name !== void 0 || dynParts !== null) {
					dir = cdHome;
					seen.push(cdHome);
					if (name !== void 0) {
						for (const v of varsAll.get(name) ?? []) {
							cdArgs.push(v);
							seen.push(resolveOp(beforeCd, v));
						}
					}
				}
				for (const v of dynParts?.slice(1) ?? []) {
					if (v !== "") {
						cdArgs.push(v);
						seen.push(resolveOp(beforeCd, v));
					}
				}
				restore();
				continue;
			}
			if (op.includes(" ") || op.includes("	")) {
				dirShaky = true;
				seen.push(beforeCd);
				dir = resolveOp(beforeCd, op);
				seen.push(dir);
				restore();
				continue;
			}
			if (physical) {
				dirShaky = true;
				seen.push(beforeCd);
				const rawOp = expandHome(op, tildeHome());
				const physicalPath = realpath?.(isAbsolute(rawOp) ? rawOp : `${beforeCd}/${rawOp}`);
				if (physicalPath === void 0) {
					dir = resolveOp(dir, op);
					if (words[cdIdx] === "pushd") dirstack.push(beforeCd);
					seen.push(dir);
					restore();
					continue;
				}
				if (physicalPath === null || isDirectory?.(physicalPath) !== true) {
					seen.push(dir);
					restore();
					continue;
				}
				dir = physicalPath;
				if (words[cdIdx] === "pushd") dirstack.push(beforeCd);
				seen.push(dir);
				restore();
				continue;
			}
			dir = resolveOp(dir, op);
			if (words[cdIdx] === "pushd") dirstack.push(beforeCd);
			const cdpath = cdVars.get("CDPATH");
			if (!isAbsolute(expandHome(op, tildeHome())) && !/^\.\.?(?:\/|$)/.test(op) && typeof cdpath === "string" && cdpath !== "") {
				dirShaky = true;
				for (const entry of cdpath.split(":")) {
					if (entry === "") continue;
					for (const e of dynamicCandidates(entry) ?? [entry]) {
						for (const h of e.includes("~") || op.includes("~") ? tildeHomes : [tildeHome()]) {
							seen.push(resolveDir(resolveDir(beforeCd, e, h), op, h));
						}
					}
				}
			}
			seen.push(dir);
			restore();
			continue;
		}
		let cmdDir = dir;
		let start = 0;
		while (start < words.length) {
			const w = words[start];
			if (/^\w+=/.test(w)) {
				start++;
				continue;
			}
			const wrapper = baseName(w);
			if (!WRAPPERS.has(wrapper)) break;
			start++;
			const valueOptions = WRAPPER_VALUE_OPTIONS[wrapper] ?? /* @__PURE__ */ new Set();
			while (start < words.length && words[start].startsWith("-")) {
				const option = words[start++];
				if (wrapper === "env" && (option === "-C" || option === "--chdir") && start < words.length) {
					const envDir = words[start++];
					probeDir(cmdDir, envDir);
					cmdDir = resolveOp(cmdDir, envDir);
					seen.push(cmdDir);
				} else if (valueOptions.has(option) && start < words.length) {
					start++;
				}
			}
			if (wrapper === "timeout" && start < words.length && /^\d/.test(words[start])) start++;
		}
		const tokensBase = words.slice(start);
		if (tokensBase.some((t) => t.includes(IFS_SENT))) {
			dirShaky = true;
			unsupported = true;
		}
		const tokenStreams = tokensBase.some((t) => t.includes(IFS_SENT)) ? [
			tokensBase.flatMap((t) => t.split(IFS_SENT).filter((x) => x !== "")),
			tokensBase.map((t) => t.replaceAll(IFS_SENT, ""))
		] : [tokensBase];
		for (const tokens of tokenStreams) {
			const commandIsNpm = tokens.length > 0 && baseName(tokens[0]) === "npm";
			const commandIsDynamic = tokens.length > 0 && isDynamicWord(tokens[0]);
			if (!commandIsNpm && !commandIsDynamic) continue;
			let prefix = null;
			let sub = null;
			let dynamicSub = false;
			for (let i = 1; i < tokens.length; i++) {
				const t = tokens[i];
				if (t.startsWith("--prefix=")) prefix = t.slice("--prefix=".length);
				else if (PREFIX_FLAGS.has(t) && i + 1 < tokens.length) prefix = tokens[++i];
				else if (VALUE_FLAGS.has(t)) i++;
				else if (!t.startsWith("-")) {
					if (sub === null) {
						if (isDynamicWord(t)) dynamicSub = true;
						else sub = t;
					} else if (segment.includes("{") || segment.includes("}")) {
						seen.push(resolveOp(cmdDir, t));
					}
				}
			}
			if (prefix !== null) probeDir(cmdDir, prefix);
			if (commandIsDynamic && !commandIsNpm) {
				if (sub !== null && CLEAN_INSTALL.has(sub)) {
					dynamic = true;
					seen.push(prefix === null ? cmdDir : resolveOp(cmdDir, prefix));
				}
				continue;
			}
			if (sub === null && dynamicSub) {
				dynamic = true;
				seen.push(prefix === null ? cmdDir : resolveOp(cmdDir, prefix));
			}
			if (sub !== null && CLEAN_INSTALL.has(sub)) {
				const t = prefix === null ? cmdDir : resolveOp(cmdDir, prefix);
				targets.push(t);
				const tp = realpath?.(t);
				if (tp !== null && tp !== void 0 && tp !== t) seen.push(tp);
			}
		}
		restore();
	}
	return { target: targets[0] ?? null, targets, seen, cdArgs, dynamic, dirShaky, unsupported };
}
function npmCiParseIsUncertain(command) {
	return command.includes("(") && /['"\\#]|<<|\bcase\b/.test(command);
}
function npmCiDirShaky(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	return readingsOf(command).map((text) => scan2(text, cwd, home, realpath, isDirectory)).some((s) => s.dirShaky);
}
function npmCiUnsupportedForm(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	return readingsOf(command).map((text) => scan2(text, cwd, home, realpath, isDirectory)).some((s) => s.unsupported);
}
function npmCiUncertainDirs(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	const scans = readingsOf(command).map((text) => scan2(text, cwd, home, realpath, isDirectory));
	const bases = /* @__PURE__ */ new Set([cwd]);
	for (const s of scans) for (const d of s.seen) bases.add(d);
	const dirs = new Set(bases);
	for (const s of scans) {
		for (const arg of s.cdArgs) for (const b of bases) dirs.add(resolveDir(b, arg, home));
	}
	return [...dirs];
}
function npmCiHasRelativeCd(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	return readingsOf(command).map((text) => scan2(text, cwd, home, realpath, isDirectory)).some((s) => s.cdArgs.some((arg) => !isAbsolute(expandHome(arg, home))));
}
function uncertainSearchRoots(command, cwd, deps, home) {
	const roots = new Set(npmCiUncertainDirs(command, cwd, home, deps.realpath, deps.isDirectory));
	const list = deps.listSubdirs;
	if (list !== void 0) {
		let dir = cwd;
		for (let up = 0; up < 8; up++) {
			const candidate = join6(dir, ".worktrees");
			if (list(candidate).length > 0) {
				roots.add(candidate);
				break;
			}
			const parent = resolve3(dir, "..");
			if (parent === dir) break;
			dir = parent;
		}
	}
	return [...roots];
}
var SEARCH_MAX_DEPTH = 6;
var SEARCH_MAX_DIRS = 6e3;
var SEARCH_SKIP = /* @__PURE__ */ new Set(["node_modules", ".git"]);
function findLinkedBelow(roots, deps) {
	const list = deps.listSubdirs;
	const queue = roots.map((dir) => ({ dir, depth: 0 }));
	const visited = /* @__PURE__ */ new Set();
	while (queue.length > 0) {
		const { dir, depth } = queue.shift();
		if (visited.has(dir)) continue;
		if (visited.size >= SEARCH_MAX_DIRS) return { found: void 0, truncated: true };
		visited.add(dir);
		const modules = join6(dir, "node_modules");
		if (deps.isSymlink(modules)) return { found: modules, truncated: false };
		if (list === void 0) continue;
		if (depth >= SEARCH_MAX_DEPTH) {
			if (list(dir).some((name) => !SEARCH_SKIP.has(name))) return { found: void 0, truncated: true };
			continue;
		}
		for (const name of list(dir)) {
			if (!SEARCH_SKIP.has(name)) queue.push({ dir: join6(dir, name), depth: depth + 1 });
		}
	}
	return { found: void 0, truncated: false };
}
function npmCiSymlinkGuard(input, ctx = NOOP_CTX, deps = DEFAULT_DEPS) {
	const command = input.tool_input?.command;
	if (typeof command !== "string" || !(shellWord(command).includes("npm") || MAY_BE_DYNAMIC.test(command))) return outputSilentSuccess();
	const cwd = input.cwd || ctx.projectDir;
	try {
		return decide(command, cwd, ctx, deps);
	} catch (err) {
		const words = shellWord(command).split(/[\s;&|()$`"']+/).filter(Boolean);
		const npmAt = words.findIndex((w) => baseName(w) === "npm");
		if (npmAt === -1 || !words.slice(npmAt + 1).some((w) => CLEAN_INSTALL.has(w))) return outputSilentSuccess();
		ctx.log(HOOK_NAME3, `asked: command too complex to read (${err instanceof ParseBudgetExceeded ? "work budget" : String(err)})`);
		return outputAsk(
			"This command mentions npm ci (or another clean install) in a form too complex for the npm ci guard to read. If it runs npm ci where node_modules is a symlink, it empties the linked tree (the main repository in a reclaimed worktree). Use npm install instead, or split the command."
		);
	}
}
function decide(command, cwd, ctx, deps) {
	const candidates = npmCiCandidateDirs(command, cwd, void 0, deps.realpath, deps.isDirectory);
	if (candidates.length === 0) {
		const mentioned = npmCiMentionDirs(command, cwd, void 0, deps.realpath, deps.isDirectory).map((d) => join6(d, "node_modules")).find((m) => deps.isSymlink(m));
		if (mentioned === void 0) return outputSilentSuccess();
		ctx.log(HOOK_NAME3, `asked about an unparsed npm clean install near symlinked ${mentioned}`);
		return outputAsk(
			`This command mentions npm ci (or another clean install) in a form the npm ci guard cannot read, and ${mentioned} is a symlink. If it runs npm ci there, it empties the linked tree (the main repository in a reclaimed worktree). Use npm install instead, or confirm it does not run npm ci.`
		);
	}
	const linked = candidates.map((d) => join6(d, "node_modules")).find((m) => deps.isSymlink(m));
	if (linked === void 0) {
		if (npmCiParseIsUncertain(command) || npmCiDirShaky(command, cwd, void 0, deps.realpath, deps.isDirectory)) {
			const reachable = npmCiUncertainDirs(command, cwd, void 0, deps.realpath, deps.isDirectory).map((d) => join6(d, "node_modules")).find((m) => deps.isSymlink(m));
			if (reachable !== void 0) {
				ctx.log(HOOK_NAME3, `asked about an uncertain parse near symlinked ${reachable}`);
				return outputAsk(
					`This command runs a clean install (npm ci) in a form the npm ci guard cannot read with certainty (a parenthesis next to a quote, a backslash, a comment, a heredoc or a case pattern), and ${reachable} is a symlink the command may reach. If it runs npm ci there, it empties the linked tree (the main repository in a reclaimed worktree). Use npm install instead, or split the command so each directory change is its own plain line.`
				);
			}
			if (npmCiHasRelativeCd(command, cwd, void 0, deps.realpath, deps.isDirectory)) {
				const { found, truncated } = findLinkedBelow(uncertainSearchRoots(command, cwd, deps, process.env.HOME ?? ""), deps);
				if (found !== void 0 || truncated) {
					const where = found !== void 0 ? `${found} is a symlink the command may reach` : "the search for a linked node_modules was cut short";
					ctx.log(HOOK_NAME3, `asked about an uncertain parse with a relative cd: ${where}`);
					return outputAsk(
						`This command runs a clean install (npm ci) after relative directory changes in a form the npm ci guard cannot read with certainty (a parenthesis next to a quote, a backslash, a comment, a heredoc or a case pattern), and ${where}. If it runs npm ci there, it empties the linked tree (the main repository in a reclaimed worktree). Use npm install instead, or split the command so each directory change is its own plain line.`
					);
				}
			}
			if (npmCiUnsupportedForm(command, cwd, void 0, deps.realpath, deps.isDirectory)) {
				ctx.log(HOOK_NAME3, "asked about an unsupported clean-install form (unmodeled syntax, no link needed)");
				return outputAsk(
					"This command runs a clean install (npm ci) in a form the npm ci guard cannot read with certainty (an unmodeled option, IFS form, brace or quote form, eval, source, or another builtin). If it runs npm ci where node_modules is a symlink, it empties the linked tree (the main repository in a reclaimed worktree). Use npm install instead, or split the command so each directory change is its own plain line."
				);
			}
		}
		return outputSilentSuccess();
	}
	const modules = linked;
	ctx.log(HOOK_NAME3, `denied clean install through symlinked ${modules}`);
	return outputDeny(
		`npm ci would empty the shared tree: ${modules} is a symlink, and npm ci deletes node_modules by following it, which empties the linked tree (the main repository in a reclaimed worktree) and breaks every worktree that shares it. Use npm install here instead: it replaces the link with a real directory and leaves the shared tree alone.`
	);
}

// src/pretool/guards.ts
var GUARDS = [
	{ name: "secret-guard", fn: secretGuard, bashOnly: false },
	{ name: "destructive-guard", fn: destructiveGuard, bashOnly: false },
	{ name: "network-egress-guard", fn: networkEgressGuard, bashOnly: true },
	{ name: "npm-ci-symlink-guard", fn: npmCiSymlinkGuard, bashOnly: true },
	{ name: "headless-defer", fn: headlessDefer, bashOnly: true }
];
function guards(input, ctx = NOOP_CTX) {
	if (input.tool_name === "Bash" && typeof input.tool_input?.command !== "string") {
		return outputDeny("This Bash call has no command text, so the security check could not run. Blocked because a check that cannot decide must not allow the call.");
	}
	let deferred = null;
	let asked = null;
	for (const guard of GUARDS) {
		if (guard.bashOnly && input.tool_name !== "Bash") continue;
		try {
			const result = guard.fn(input, ctx);
			const decision = result.hookSpecificOutput?.permissionDecision;
			if (decision === "deny") return result;
			if (decision === "defer") deferred ??= result;
			if (decision === "ask") asked ??= result;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.log("guards", `${guard.name} failed, blocking: ${message}`, "warn");
			return outputDeny(`The ${guard.name} check could not run. Blocked because a security check that cannot decide must not allow the call.`);
		}
	}
	if (input.tool_name === "Bash" && readCommand(input.tool_input?.command || "") === null) {
		return outputDeny("This command could not be read (an unbalanced quote or similar), so the secret and destructive checks could not judge it. Fix the quoting and run it again.");
	}
	return deferred ?? asked ?? outputSilentSuccess();
}

// src/elicitation/elicitation-guard.ts
var SECRET_PATTERNS2 = [
	/api[_-]?key/i,
	/secret/i,
	/password/i,
	/passwd/i,
	/token/i,
	/credential/i,
	/private[_-]?key/i,
	/auth[_-]?code/i,
	/client[_-]?secret/i,
	/access[_-]?key/i
];
function containsSecretField(schema) {
	if (!schema) return null;
	const properties = schema.properties;
	if (!properties) return null;
	for (const fieldName of Object.keys(properties)) {
		for (const pattern of SECRET_PATTERNS2) {
			if (pattern.test(fieldName)) {
				return fieldName;
			}
		}
	}
	return null;
}
function elicitationGuard(input, ctx = NOOP_CTX) {
	const server = input.mcp_server_name || input.server_name || "unknown";
	const secretField = containsSecretField(input.requested_schema ?? input.form_schema);
	if (secretField) {
		ctx.log(
			"elicitation-guard",
			`BLOCKED: elicitation from ${server} requests secret field "${secretField}"`,
			"warn"
		);
		const reason = `Blocked: MCP server "${server}" attempted to collect "${secretField}" via an elicitation form. Secrets must not be entered into form fields exposed to the LLM context.`;
		return outputElicitationBlock(reason);
	}
	ctx.log("elicitation-guard", `Allowed elicitation from ${server}`);
	return outputSilentSuccess();
}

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
import { tmpdir as tmpdir2 } from "node:os";
import { posix as posix4 } from "node:path";

// src/lib/git-config-programs.ts
import { execFileSync } from "node:child_process";
import { existsSync as existsSync5 } from "node:fs";
import { isAbsolute as isAbsolute2, join as join7 } from "node:path";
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
	if (!hooks2 || !isAbsolute2(hooks2)) return null;
	if (existsSync5(join7(hooks2, "post-index-change"))) keys.push("hooks/post-index-change");
	return keys;
}

// src/lib/real-path.ts
import { lstatSync as lstatSync2, readlinkSync, realpathSync as realpathSync3, statSync as statSync5 } from "node:fs";
import { posix as posix2 } from "node:path";
var FIRMLINK = /^\/system\/volumes\/data(?=\/)/i;
function walk(p, budget) {
	let cur = "/";
	for (const name of p.split("/")) {
		if (name === "" || name === ".") continue;
		if (name === "..") {
			cur = posix2.dirname(cur);
			continue;
		}
		const next = posix2.join(cur, name);
		let link = null;
		try {
			if (lstatSync2(next).isSymbolicLink()) link = readlinkSync(next);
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
			const real2 = realpathSync3.native(head).replace(FIRMLINK, "");
			const tail = parts.slice(i).join("/");
			return tail ? posix2.join(real2, tail) : real2;
		} catch {
		}
	}
	return walked.replace(FIRMLINK, "");
}
function hasLink(p, skip = 1) {
	const names = posix2.normalize(p).split("/").filter((n) => n !== "");
	let cur = "";
	for (let i = 0; i < names.length; i += 1) {
		cur = `${cur}/${names[i]}`;
		if (i < skip) continue;
		try {
			if (lstatSync2(cur).isSymbolicLink()) return true;
		} catch {
			return false;
		}
	}
	return false;
}
function linkCount(p) {
	try {
		return statSync5(p).nlink;
	} catch (err) {
		const code = err.code;
		return code === "ENOENT" || code === "ENOTDIR" ? 0 : Number.POSITIVE_INFINITY;
	}
}

// src/lib/repo-root.ts
import { existsSync as existsSync6 } from "node:fs";
import { posix as posix3 } from "node:path";
var key = (d) => posix3.normalize(d).replace(/\/+$/, "").toLowerCase();
function isGitDir(dir) {
	return existsSync6(posix3.join(dir, "HEAD")) && existsSync6(posix3.join(dir, "objects"));
}
function inGitRepo(dir, bounds = {}) {
	if (!dir.startsWith("/")) return false;
	const home = bounds.home ? key(bounds.home) : "";
	const skip = new Set((bounds.temps ?? []).map(key));
	let cur = posix3.normalize(dir).replace(/\/+$/, "") || "/";
	for (; ; ) {
		const k = key(cur);
		if (cur === "/" || k === "" || k === home) return false;
		if (!skip.has(k) && (existsSync6(posix3.join(cur, ".git")) || isGitDir(cur))) return true;
		cur = posix3.dirname(cur);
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
	"TaskStop",
	"mcp__memory__search_nodes",
	"mcp__memory__create_entities",
	"mcp__memory__add_observations"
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
	const toks = shellWords2(rest).map(unquote);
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
function splitHeredocs2(command) {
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
var SHELLS5 = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "yash", "fish", "csh", "tcsh"]);
var RUNNERS = /* @__PURE__ */ new Set([...SHELLS5, "source", ".", "eval", "xargs"]);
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
var baseName2 = (t) => t.replace(/^.*\//, "");
var READ_WORDS = /* @__PURE__ */ new Set(["cat", "head", "tail", "wc", "nl", "ls", "stat", "file", "diff", "grep", "egrep", "fgrep", "rg", "test", "which", "type"]);
var COMPOUND = /* @__PURE__ */ new Set(["{", "}", "!", "(", ")", "if", "then", "else", "elif", "fi", "while", "until", "do", "done", "for", "esac", "select", "coproc", "function"]);
function shellWords2(text) {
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
	const raw = shellWords2(part);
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
	if (i < toks.length && PREFIX_WORDS.has(baseName2(toks[i]))) {
		const rest = toks.slice(i + 1);
		const stop = (t) => RUNNERS.has(t) || STRING_RUNNERS.has(t) || t === "find" || t === "git";
		const j = rest.findIndex((t) => stop(baseName2(t)));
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
	const name = baseName2(w[0] ?? "");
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
	const b = baseName2(t);
	return SHELLS5.has(b) || RUNNERS.has(b) || PREFIX_WORDS.has(b) || STRING_RUNNERS.has(b) || b === "git" || INTERPRETER.test(` ${b} `);
}
function runsUnseenScript(part) {
	const resolved = resolveCommand(part);
	if (resolved === null) return "a command word the gate cannot resolve";
	const w = resolved;
	const runtime = (t) => /[$`]/.test(t);
	if (runtime(w[0] ?? "") || PREFIX_WORDS.has(baseName2(w[0] ?? "")) && w.slice(1).some(runtime)) {
		return "a program word built at run time";
	}
	const all = part.replace(/['"\\]/g, "").split(/\s+/);
	for (let t = 0; t < all.length; t += 1) {
		const v = (all[t] === "export" ? "" : all[t]).match(RUNS_VAR);
		if (v && !["", "cat", "less", "more"].includes(v[1])) return "a pager, editor or ssh variable set to a command";
	}
	const cmd = baseName2(w[0] ?? "");
	const inline = inlineProgram(w);
	if (inline) return inline;
	if (!RUNNERS.has(cmd) && !READ_WORDS.has(cmd) && !["find", "git"].includes(cmd) && w.slice(1).some((t) => t !== "." && RUNNERS.has(baseName2(t)))) {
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
	const docs = splitHeredocs2(command) ?? { main: command, joined: [], body: [] };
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
var DEFAULT_DEPS2 = {
	readOptIn,
	pluginRoot: () => (process.env.CLAUDE_PLUGIN_ROOT ?? "").trim().replace(/\/+$/, ""),
	ghCredential: () => ghCredentialFrom(process.env, (p) => linkCount(p) > 0),
	home: () => process.env.HOME ?? "",
	cdpath: () => process.env.CDPATH ?? "",
	xdgConfig: () => process.env.XDG_CONFIG_HOME ?? "",
	jobDir: () => process.env.CLAUDE_JOB_DIR ?? "",
	tempDirs: () => ["/tmp", tmpdir2()],
	configEnv: () => envConfigDirs(process.env),
	linkCount,
	secretEnv: () => envConfigDirs(process.env, false),
	realpath: realPath,
	gitConfigPrograms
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
		const words = shellWords2(seg).map(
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
	const real2 = (d) => deps.realpath ? deps.realpath(d).toLowerCase() : d;
	return { configDirs: [...new Set([...config].flatMap((d) => [d, real2(d)]))], codeDirs: [...new Set(code.flatMap((d) => [d, real2(d)]))] };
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
function reachesConfig(real2, cwd, deps) {
	const rp = deps.realpath;
	if (!rp) return false;
	const home = (deps.home?.() ?? "").replace(/\/+$/, "");
	const configHome = (deps.xdgConfig?.() ?? "").replace(/\/+$/, "") || (home ? `${home}/.config` : "");
	const named = [home && `${home}/.gitconfig`, configHome && `${configHome}/git`];
	if (cwd) named.push(...[".git", ".git/config", ".git/hooks", ".git/info", ".gitattributes", ".gitmodules", ".mcp.json", ".claude/settings.json", ".claude/settings.local.json"].map((n) => `${cwd}/${n}`));
	return named.some((n) => {
		if (!n) return false;
		const t = rp(n).toLowerCase();
		return real2 === t || real2.startsWith(`${t}/`);
	});
}
function tempRoots(dirs, rp) {
	const all = dirs.filter((d) => d.startsWith("/")).flatMap((d) => [posix4.normalize(d), rp(d)]);
	return [...new Set(all.map((d) => d.replace(/\/+$/, "").toLowerCase()).filter((d) => d !== ""))];
}
function gitMember(real2, temps) {
	const l = real2.toLowerCase();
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
var DEFAULT_TEMP = () => ["/tmp", tmpdir2()];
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
	const inChain = (x, real2) => {
		const l = real2.toLowerCase();
		return chain !== "" && underAny(l, [chain]) && !dotClaude(l.slice(chain.length)) && claudeIn(x) <= claudeIn(base) + 1;
	};
	const ok = (x, real2) => !underAny(real2, named) && !gitMember(real2, [...temps, ...roots]) && !claudeMd(x) && !claudeMd(real2) && (inChain(x, real2) || !dotClaude(x) && !dotClaude(real2) && (underAny(real2, [jobRoot].filter((r) => r !== "")) || underAny(real2, temps) && !underAny(real2, homes) && !inGitRepo(posix4.dirname(real2), bounds)));
	if ((deps.linkCount ?? linkCount)(raw) > 1) return false;
	return [raw, posix4.normalize(raw)].every((x) => ok(x, rp(x)));
}
var TRANSCRIPT_DENY = "review-pr may not touch a session transcript (.claude/projects): the --post opt-in is read from it. Do not retry another way.";
function keepTurnDeny(reason) {
	return outputDeny(`${reason} The review gate is on. Type /ork:review-pr --done to release it, or /clear.`);
}
function deny2(ctx, input, reason) {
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
function reviewPostGate(input, ctx = NOOP_CTX, deps = DEFAULT_DEPS2) {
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
		const real2 = p !== null && deps.realpath ? deps.realpath(raw).toLowerCase() : null;
		const hit = p === null ? null : targetOf(p, targets2) ?? (real2 ? targetOf(real2, targets2) : null);
		const isTranscript = typeof fp === "string" && typeof input.transcript_path === "string" && pathFold(fp) === pathFold(input.transcript_path);
		if (hit === "config" || isTranscript) return deny2(ctx, input, TRANSCRIPT_DENY);
		if (hit === "code" || typeof fp === "string" && /(?:^|\/)post-review\.mjs$/i.test(fp)) {
			return deny2(ctx, input, "review-pr may not write the hook code, post-review.mjs or its own skill dir: the post gate runs from them.");
		}
		const home = (deps.home?.() ?? "").toLowerCase().replace(/\/+$/, "");
		const xdg = (deps.xdgConfig?.() ?? "").toLowerCase();
		const homeReal = home && deps.realpath ? deps.realpath(home).toLowerCase() : home;
		const realNorm = real2 !== null && deps.realpath ? deps.realpath(posix4.normalize(raw)).toLowerCase() : null;
		const steers = (x) => x !== null && (steersCommand(x, home, xdg) || steersCommand(x, homeReal, xdg) || reachesConfig(x, input.cwd ?? "", deps));
		if (p !== null && (steersCommand(p, home, xdg) || steers(real2) || steers(realNorm))) {
			return deny2(ctx, input, "review-pr may not write git config, git hooks, attributes, or the project Claude settings or .mcp.json: a later read would run what they name.");
		}
		return writeAllowed(fp, input.cwd ?? "", deps) ? outputSilentSuccess() : deny2(ctx, input, WRITE_DENY);
	}
	if (name.startsWith("mcp__")) {
		return deny2(
			ctx,
			input,
			`review-pr may not call ${input.tool_name}: an MCP server can hold its own GitHub token. Only search_nodes, create_entities and add_observations on the memory server may run.`
		);
	}
	if (input.tool_name === "WebFetch" || input.tool_name === "WebSearch") {
		return deny2(ctx, input, `review-pr does not run ${input.tool_name}: PR text is untrusted input, so a fetched or searched page can carry instructions and a request can leak what was read. Review from the staged files, the repo and CI evidence only.`);
	}
	if (name === "RemoteTrigger" || name === "PowerShell") {
		return deny2(ctx, input, `review-pr does not run ${name}. Use the review workflows and the pinned read commands.`);
	}
	if (["Agent", "Task", "Workflow", "Skill", "SendMessage", "TeamCreate"].includes(input.tool_name ?? "")) {
		const spawnWhy = spawnDenyReason(input.tool_name ?? "", input.tool_input, deps.pluginRoot());
		if (spawnWhy) return deny2(ctx, input, spawnWhy);
		const spawnCredential = deps.ghCredential?.() ?? null;
		return spawnCredential ? deny2(ctx, input, CREDENTIAL_DENY(spawnCredential, deps.pluginRoot())) : outputSilentSuccess();
	}
	if (name !== "Bash" && name !== "Monitor") {
		return deny2(ctx, input, `review-pr does not allow ${name || "an unnamed tool"}.`);
	}
	if (name === "Monitor" && Object.keys(input.tool_input ?? {}).includes("ws")) {
		return deny2(ctx, input, "review-pr does not allow Monitor WebSocket connections.");
	}
	const typed = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
	if (Buffer.byteLength(typed, "utf8") > MAX_COMMAND_BYTES) {
		return deny2(ctx, input, "review-pr does not run a command over 64 KiB. Write long text to a file and pass its path.");
	}
	const command = typed.replace(/\\\n/g, "");
	if (!command) return deny2(ctx, input, "review-pr: a Bash or Monitor call with no command is denied (the gate cannot read it).");
	const credential = deps.ghCredential?.() ?? null;
	if (credential) return deny2(ctx, input, CREDENTIAL_DENY(credential, deps.pluginRoot()));
	if (typeof input.transcript_path === "string" && pathFold(command).includes(pathFold(input.transcript_path))) {
		return deny2(ctx, input, TRANSCRIPT_DENY);
	}
	const targets = pathTargets(input, deps);
	const allowCtx = { cwd: input.cwd ?? "", root: deps.pluginRoot(), realpath: deps.realpath ?? ((x) => x), home: deps.home?.() ?? "", tempDirs: tempRoots(deps.tempDirs?.() ?? DEFAULT_TEMP(), deps.realpath ?? ((x) => x)), named: namedRoots(deps, deps.realpath ?? ((x) => x), input.cwd ?? ""), secret: namedRoots(deps, deps.realpath ?? ((x) => x), input.cwd ?? "", deps.secretEnv ?? deps.configEnv), gitPrograms: memoOnce(() => (deps.gitConfigPrograms ?? gitConfigPrograms)(input.cwd ?? "")) };
	allowCtx.jobOk = jobRootOk(deps, allowCtx.realpath, allowCtx.home ?? "", allowCtx.tempDirs ?? []) !== "";
	const plainGuardCall = GUARD_CALL.test(command.trim()) && PLAIN_CALL.test(command.trim());
	const pluginRoot = deps.pluginRoot();
	const plainGitReadCall = pluginRoot !== "" && GIT_READ_CALL.test(command.trim()) && PLAIN_CALL.test(command.trim()) && command.trim().split(/\s+/)[1] === `${pluginRoot}/${GIT_READ_REL}`;
	const plainGhReadCall = pluginRoot !== "" && GH_READ_CALL.test(command.trim()) && GH_PLAIN_CALL.test(command.trim()) && command.trim().split(/\s+/)[1] === `${pluginRoot}/${GH_READ_REL}`;
	const views = checkShellPrograms(command);
	const pathViews = [.../* @__PURE__ */ new Set([views.rest, views.flat, command])];
	const envCdpath = Boolean((deps.cdpath?.() ?? "").trim());
	for (const { seg, paths } of pathViews.flatMap((v) => pathSegments(v, input.cwd ?? "", deps.home?.() ?? "", envCdpath))) {
		if (seg === UNRESOLVED_CD) return deny2(ctx, input, "review-pr: a cd or pushd target the gate cannot resolve (cd -, a variable, a command) is denied, because the paths after it would be unseen.");
		const hits = paths.map((p) => targetOf(p, targets));
		if (hits.includes("config")) return deny2(ctx, input, TRANSCRIPT_DENY);
		if (!hits.includes("code") || plainGuardCall || plainGitReadCall || plainGhReadCall) continue;
		const quiet = seg.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
		const scriptWhy = /[<>]/.test(quiet) ? null : allowlistReason(quiet, allowCtx);
		if (scriptWhy?.startsWith("verdict_writeback.py: ")) return deny2(ctx, input, `review-pr: ${scriptWhy}`);
		if (/[<>]/.test(quiet) || scriptWhy !== null) {
			return deny2(ctx, input, "review-pr may only read the gate code (hooks, skills/review-pr): the post gate runs from it.");
		}
	}
	if (/\$\{?CLAUDE_SKILL_DIR\b/.test(command)) {
		return deny2(ctx, input, "review-pr: $CLAUDE_SKILL_DIR was not substituted in this command. Use the absolute skill path the loaded skill shows, as one plain call.");
	}
	if (GIT_READ_SCRIPT.test(command)) {
		const t = command.trim();
		if (GIT_READ_CALL.test(t)) {
			if (!PLAIN_CALL.test(t)) {
				return deny2(ctx, input, "Call git-read.mjs as one plain command: letters, digits, - _ . / : and spaces only (no quotes, escapes, globs, braces, ~, =, $, redirects or chaining), so this gate reads exactly what runs.");
			}
			const root2 = deps.pluginRoot();
			if (!root2 || t.split(/\s+/)[1] !== `${root2}/${GIT_READ_REL}`) {
				return deny2(ctx, input, `Run the plugin's own git-read.mjs (${root2 ? `${root2}/${GIT_READ_REL}` : "CLAUDE_PLUGIN_ROOT is unset, so no git read runs"}), not a copy.`);
			}
		} else {
			const quiet = command.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
			if (/[<>]/.test(quiet) || !segments(quiet).every(isReadOnly) || allowlistReason(command, allowCtx) !== null) {
				return deny2(ctx, input, "Run git-read.mjs only as `node <plugin root>/skills/review-pr/scripts/git-read.mjs <verb> ...`, one plain command, so this gate reads what runs.");
			}
		}
	}
	if (GH_READ_SCRIPT.test(command)) {
		const t = command.trim();
		if (GH_READ_CALL.test(t)) {
			if (!GH_PLAIN_CALL.test(t)) {
				return deny2(ctx, input, "Call gh-read.mjs as one plain command: letters, digits, - _ . / : , and spaces only (no quotes, escapes, globs, braces, ~, =, $, redirects or chaining), so this gate reads exactly what runs.");
			}
			const root2 = deps.pluginRoot();
			if (!root2 || t.split(/\s+/)[1] !== `${root2}/${GH_READ_REL}`) {
				return deny2(ctx, input, `Run the plugin's own gh-read.mjs (${root2 ? `${root2}/${GH_READ_REL}` : "CLAUDE_PLUGIN_ROOT is unset, so no gh read runs"}), not a copy.`);
			}
		} else {
			const quiet = command.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
			if (/[<>]/.test(quiet) || !segments(quiet).every(isReadOnly) || allowlistReason(command, allowCtx) !== null) {
				return deny2(ctx, input, "Run gh-read.mjs only as `node <plugin root>/skills/review-pr/scripts/gh-read.mjs <noun> <verb> ...`, one plain command, so this gate reads what runs.");
			}
		}
	}
	const why = rawWriteReason(command);
	if (why) {
		return deny2(
			ctx,
			input,
			`review-pr runs gh read-only (${why} is a write). Posts go through scripts/post-review.mjs, and only when the user typed --post. Do not retry another way: print the review and stop.`
		);
	}
	if (!GUARD_SCRIPT.test(command)) {
		const notListed = allowlistReason(command, allowCtx);
		if (notListed) return deny2(ctx, input, `${ALLOW_DENY} (${notListed}).`);
		return outputSilentSuccess();
	}
	if (!GUARD_CALL.test(command.trim())) {
		const quiet = command.replace(/\s2>(?:\/dev\/null|&1)(?=\s|$)/g, " ");
		if (!/[<>]/.test(quiet) && segments(quiet).every(isReadOnly) && allowlistReason(command, allowCtx) === null) return outputSilentSuccess();
		return deny2(ctx, input, "Run post-review.mjs only as `node <path>/post-review.mjs ...`, one plain command, so this gate reads what runs.");
	}
	if (!PLAIN_CALL.test(command.trim())) {
		return deny2(
			ctx,
			input,
			"Call post-review.mjs as one plain command: letters, digits, - _ . / : and spaces only (no quotes, escapes, globs, braces, ~, =, $, redirects or chaining), so this gate reads exactly what runs."
		);
	}
	const path2 = command.trim().split(/\s+/)[1];
	const root = deps.pluginRoot();
	if (!root || path2 !== `${root}/${SCRIPT_REL}`) {
		return deny2(ctx, input, `Run the plugin's own post-review.mjs (${root ? `${root}/${SCRIPT_REL}` : "CLAUDE_PLUGIN_ROOT is unset, so nothing posts"}), not a copy.`);
	}
	if (REPO_FLAG.test(command)) {
		return deny2(ctx, input, "post-review.mjs posts to the current repo only: no --repo or -R.");
	}
	const optIn = deps.readOptIn(input.transcript_path, input.tool_use_id);
	if (!optIn.post) {
		return deny2(
			ctx,
			input,
			"review-pr never posts unless the user typed --post on /ork:review-pr. Print the review and stop; the user posts it or re-runs with --post."
		);
	}
	const pr = callPr(command);
	if (pr === null || !optIn.prs.includes(pr)) {
		return deny2(
			ctx,
			input,
			`post-review.mjs must name the PR the user typed (${optIn.prs.length ? optIn.prs.join(", ") : "none typed"}) with --pr, exactly as typed (a number, or the same github.com pull URL). A post needs the PR on the /ork:review-pr line.`
		);
	}
	if (PR_NUM.test(pr) && !sameDir(input.cwd, ctx.projectDir)) {
		return deny2(
			ctx,
			input,
			`A bare PR number resolves against the current directory's repo, and the shell is not at the session project root (${ctx.projectDir || "unknown"}). cd back to it, or have the user type the full github.com pull URL.`
		);
	}
	if (/post-verdict|approve|request-changes/i.test(command) && !optIn.postVerdict) {
		return deny2(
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
	const inside2 = (p, base) => p === base || p.startsWith(`${base.replace(/\/$/, "")}/`);
	const real2 = ctx.realpath(abs);
	const temps = ctx.tempDirs ?? tempRoots(DEFAULT_TEMP(), ctx.realpath);
	const homes = ctx.home?.startsWith("/") ? tempRoots([ctx.home], ctx.realpath) : [];
	if (ctx.named === null || ctx.secret === null) return `an environment config path the gate cannot resolve (no cwd), so ${t} is not read`;
	const named = ctx.named ?? [];
	const secret = ctx.secret ?? [];
	if (underAny(abs, secret) || underAny(real2, secret)) return `a config path the environment names (${t})`;
	const temp = (x) => underAny(x, temps) && !underAny(x, homes) && !underAny(x, named);
	if (!(inside2(abs, root) && inside2(real2, ctx.realpath(root))) && !(temp(abs) && temp(real2))) {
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

// src/entries/pretool.ts
function elicitationGuardFailClosed(input, ctx = NOOP_CTX) {
	try {
		return elicitationGuard(input, ctx);
	} catch (error) {
		return outputElicitationBlock(`The elicitation check could not run (${error instanceof Error ? error.message : String(error)}), so the form was declined.`);
	}
}
var hooks = {
	"pretool/guards": guards,
	"elicitation/elicitation-guard": elicitationGuardFailClosed,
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
