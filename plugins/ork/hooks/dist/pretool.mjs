// OrchestKit Hooks - pretool bundle
// ork-build-id: 62ab3abb2e694a76


// src/pretool/guards.ts
import { Script } from "node:vm";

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
var REFERENCE = /\$(?:[A-Za-z_]\w*|\{[^{}\n]*\}|\d)/y;
var CHARGE_EVERY = 4096;
function outerExpanded(text, charge = () => {
}) {
	const out = [];
	let state = "plain";
	let charged = 0;
	for (let i = 0; i < text.length; i++) {
		if (i - charged >= CHARGE_EVERY) {
			charge(i - charged);
			charged = i;
		}
		const c = text[i];
		REFERENCE.lastIndex = i;
		const reference = c === "$" ? REFERENCE.exec(text)?.[0] : void 0;
		if (reference) {
			if (state === "single") out.push(`'"${reference}"'`);
			else if (state === "ansi") out.push(`'"${reference}"$'`);
			else {
				let slashes = 0;
				while (text[i - 1 - slashes] === "\\") slashes++;
				if (slashes % 2 === 1) out.pop();
				out.push(reference);
			}
			i += reference.length - 1;
			continue;
		}
		const next = text[i + 1];
		if (state === "single") {
			if (c === "'") state = "plain";
		} else if (state === "ansi") {
			if (c === "\\" && next !== void 0) {
				out.push(c + next);
				i++;
				continue;
			}
			if (c === "'") state = "plain";
		} else if (c === "\\") {
			if (next !== "$" && next !== void 0) {
				out.push(c + (next === LITERAL_DOLLAR ? "$" : next));
				i++;
				continue;
			}
		} else if (state === "double") {
			if (c === '"') state = "plain";
		} else if (c === "'") state = "single";
		else if (c === '"') state = "double";
		else if ((c === "$" || c === LITERAL_DOLLAR) && next === "'") {
			out.push("$'");
			i++;
			state = "ansi";
			continue;
		}
		out.push(c === LITERAL_DOLLAR ? "$" : c);
	}
	charge(text.length - charged);
	return out.join("");
}
var asWritten = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
function readings(text, charge) {
	const written = asWritten(text);
	if (!text.includes("$")) return [written];
	const expanded = outerExpanded(text, charge);
	return expanded === written ? [written] : [written, expanded];
}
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
	const segments = [];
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
		if (seg.words.length > 0 || seg.writes.length > 0 || seg.hereStrings.length > 0) segments.push(seg);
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
	return segments;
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
		const spec = WRAPPER_ARGS[(words[i] ?? "").split("/").pop() ?? ""];
		if (!spec) break;
		i++;
		let positional = spec.positional;
		while (i < words.length) {
			const w = words[i];
			if (w === "--") {
				i++;
				break;
			}
			if (w.startsWith("-") && w.length > 1) {
				i += spec.valued.includes(w) ? 2 : 1;
			} else if (positional > 0) {
				positional--;
				i++;
			} else break;
		}
	}
	const program = (words[i] ?? "").split("/").pop() ?? "";
	return { program, args: words.slice(i + 1) };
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
	const plain3 = text.replace(/\$\{[a-zA-Z_]\w*\}/g, "@");
	requireSyntax(/[{}]/.test(plain3) && !/['"`\\#()[\]]|\$(?![a-zA-Z_])/.test(plain3));
	for (const [, body] of plain3.matchAll(/\{([^{}]*)\}/g)) {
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
			const plain3 = (w) => quotes(w.raw) === w.subs.reduce((sum, sub) => sum + quotes(sub.text), 0);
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
					requireSyntax(plain3(left) && (!right || plain3(right)));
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
var SHELLS = /* @__PURE__ */ new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);
var MAX_DEPTH = 5;
function cpuMs() {
	const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage();
	return (user + system) / 1e3;
}
var LIMITS = { work: 1048576, runs: 1e4, deadline: 300, now: cpuMs };
var ARG_COST = 64;
var XARGS_VALUED = { short: "IJRSLnPdEsa", long: ["arg-file", "delimiter", "max-args", "max-chars", "max-procs", "process-slot-var"] };
var SU_VALUED = { short: "cgGsuw", long: ["command", "session-command", "group", "supp-group", "shell", "user", "whitelist-environment"] };
var UNKNOWN = "$_";
var DERIVED = /* @__PURE__ */ Symbol("unread input");
var SCREEN = { pipe: null, files: [], captured: false };
var CAPTURED = { pipe: null, files: [], captured: true };
function syntaxOnly(options) {
	return options.some((text) => /^-[a-zA-Z]*n/.test(text)) && !options.some((text) => /^-[a-zA-Z]*i/.test(text));
}
var Stop = class extends Error {
};
function meter(limits) {
	const spent = { work: 0, runs: 0, complete: true };
	const end = limits.now() + limits.deadline;
	return {
		spent,
		charge(cost) {
			spent.work += cost;
			if (limits.now() >= end) {
				limits.onTimeout?.();
				throw new Stop();
			}
			if (spent.work > limits.work) throw new Stop();
		}
	};
}
var canExtend = (command) => /[<>|$]/.test(command);
var liveBody = (body) => body.replace(/\\([$`\\])/g, (_, c) => c === "$" ? LITERAL_DOLLAR : c);
function isStdin(path2) {
	const name = path2.replace(/\/(?:\.?\/)+/g, "/");
	return name === "-" || name === "/dev/stdin" || /^(?:\/dev|\/proc\/(?:self|thread-self))\/fd\/0$/.test(name);
}
var toStdout = ({ fd, op }) => op[0] === ">" && (fd === void 0 || Number(fd) === 1) || op[0] === "&";
var toStdin = ({ fd, op }) => op[0] === "<" && (fd === void 0 || Number(fd) === 0);
var isBareExec = (words) => words.includes("exec") && words.every((word) => /^(?:[A-Za-z_]\w*\+?=[\s\S]*|command|builtin|exec|--|-[cl]+)$/.test(word));
var baseName = (path2) => path2.slice(path2.lastIndexOf("/") + 1);
function walkRuns(command, sink, limits = LIMITS, extended = false) {
	const { charge, spent } = meter(limits);
	let hereSeen = false;
	let execStdin = false;
	const written = /* @__PURE__ */ new Map();
	function unquoted(word) {
		if (!word.value.includes("$")) return word.value;
		charge(word.raw.length);
		const read = readCommand(word.raw);
		const same = read?.length === 1 && read[0].words.length === 1 && asWritten(read[0].words[0]) === word.value;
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
	function scriptOf(text) {
		if (!extended) return { written: asWritten(text) };
		const [written2, second] = readings(text, charge);
		return { written: written2, second };
	}
	const unfollowed = (at) => extended && (hereSeen || at.stdin.length > 0) ? [DERIVED] : [];
	function expanded({ text, feed }) {
		const texts = feed ? feed.filter((item) => item !== DERIVED).map((item) => item.written) : [text];
		if (texts.length === 0) return UNKNOWN;
		for (const text2 of texts) charge(text2.length + 1);
		return texts.join("\n");
	}
	const unread = (args) => args.some(({ feed }) => feed?.includes(DERIVED)) ? [DERIVED] : [];
	function script(item, at) {
		if (at.depth > MAX_DEPTH) {
			spent.complete = false;
			sink.limit();
			return [];
		}
		if (item === DERIVED) {
			sink.derived?.();
			return [DERIVED];
		}
		const text = item.written;
		charge(text.length + 1);
		const tree = readTree(text);
		if (tree.kind === "ok") return list(tree.list, at);
		charge(text.length);
		const { pipe, files, captured } = at.output;
		sink.unreadable(text, { into: () => later(pipe), files, captured });
		return unfollowed(at);
	}
	function nested(texts, at) {
		const inner = { ...at, depth: at.depth + 1 };
		return join8(
			texts.map((item) => {
				const out = script(item, inner);
				const second = item === DERIVED ? void 0 : item.second;
				return second === void 0 ? out : join8([out, subshell(() => script({ written: second }, inner))]);
			})
		);
	}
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
			const bare = extended ? isBareExec(only.words.map((word) => word.value)) : only.words.length === 1 && only.words[0].value === "exec";
			if (commands.length === 1 && bare) {
				stdin = input(only.redirects, stdin, at);
				if (stdin.length > 0) execStdin = true;
			}
			let feed = stdin;
			for (const [i, item] of commands.entries()) {
				const output = i + 1 < commands.length ? { ...at.output, pipe: { commands, next: i + 1, outer: at.output.pipe } } : at.output;
				const run = () => one(item, { ...at, stdin: feed, output });
				feed = commands.length > 1 ? subshell(run) : run();
			}
			out.push(feed);
		}
		return join8(out);
	}
	function nameOf(item) {
		charge(item.words.length + 1);
		if (item.group) return item.group.kind;
		if (item.definition) return "()";
		return programOf(item.words.map((word) => word.value)).program;
	}
	function* later(pipe) {
		for (let at = pipe; at; at = at.outer) for (let i = at.next; i < at.commands.length; i++) yield nameOf(at.commands[i]);
	}
	function writers(word, stdin, at) {
		for (const sub of word.subs) if (sub.kind === ">(") subshell(() => list(sub.list, { ...at, stdin }));
	}
	function substitutions(word, at, writersLater = false) {
		let whole;
		for (const sub of word.subs) {
			if (writersLater && sub.kind === ">(") continue;
			const output = sub.kind === ">(" ? at.output : CAPTURED;
			const out = subshell(() => list(sub.list, { ...at, output }));
			const bare = sub.kind === "`" ? word.value.length > 1 && word.value.startsWith("`") && word.value.endsWith("`") : word.value === `${sub.kind}${sub.text})`;
			if (bare && word.subs.length === 1) whole = out;
		}
		return whole;
	}
	function fromFile(path2) {
		if (!extended) return [];
		const known = written.get(baseName(path2)) ?? [];
		return hereSeen ? join8([known, [DERIVED]]) : known;
	}
	function namedFile(path2) {
		if (!extended) return [];
		return written.get(baseName(path2)) ?? (hereSeen && /[$`*?[]/.test(path2) ? [DERIVED] : []);
	}
	function writeTo(path2, feed) {
		if (extended && feed.length > 0) written.set(baseName(path2), join8([written.get(baseName(path2)) ?? [], feed]));
	}
	const mayHold = (text, seen) => extended && seen && /[$`]/.test(text) ? [DERIVED] : [];
	function input(redirects, inherited, at) {
		let stdin = inherited;
		for (const redirect of redirects) {
			const { op, target, here } = redirect;
			const earlier = hereSeen;
			if (here || op === "<<<") hereSeen = true;
			if (here) for (const sub of here.subs) subshell(() => list(sub.list, { ...at, output: CAPTURED }));
			const feed = here ? void 0 : substitutions(target, at, extended);
			if (!toStdin(redirect)) continue;
			if (here) stdin = here.expands ? [scriptOf(liveBody(here.text)), ...mayHold(here.text, earlier)] : [{ written: here.text }];
			else if (op === "<<<") {
				if (feed) stdin = feed;
				else {
					const text = unquoted(target);
					stdin = [scriptOf(text), ...mayHold(text, earlier)];
				}
			} else if (!isStdin(target.value) && target.value !== "0") stdin = feed ?? fromFile(target.value);
		}
		return stdin;
	}
	function one(item, at) {
		const { words, redirects, definition, group } = item;
		charge(words.length + 1);
		if (definition) return subshell(() => one(definition.body, at));
		const args = words.map((word) => ({ text: unquoted(word), feed: substitutions(word, at, extended) }));
		const stdin = input(redirects, at.stdin, at);
		const files = redirects.filter(toStdout).map(({ target }) => unquoted(target));
		if (files.length > 0) charge(files.length + at.output.files.length);
		const inner = { ...at, stdin, output: files.length > 0 ? { ...at.output, files: [...files, ...at.output.files] } : at.output };
		const out = group ? compound(group, inner) : program(args, files, inner, extended ? hereTexts(redirects) : []);
		if (group && files.length > 0) program([], files, at);
		if (!extended) return files.length > 0 ? [] : out;
		for (const file of files) writeTo(file, out);
		for (const word of words) writers(word, stdin, at);
		for (const redirect of redirects) if (!redirect.here) writers(redirect.target, toStdout(redirect) ? out : unfollowed(inner), at);
		if (files.length === 0) return out;
		return files.some((file) => /^\d+$|dev\/|\/fd\/|[$(]/.test(file)) ? unfollowed(inner) : [];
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
	function hereTexts(redirects) {
		const texts = [];
		for (const redirect of redirects) {
			if (!toStdin(redirect)) continue;
			if (redirect.here?.expands) texts.push(liveBody(redirect.here.text));
			else if (redirect.op === "<<<") texts.push(unquoted(redirect.target));
		}
		for (const text of texts) charge(text.length + 1);
		return texts;
	}
	function program(words, writes, at, here = []) {
		charge(words.length + 1);
		const { program: name, args: texts } = programOf(words.map((word) => word.text));
		const args = words.slice(words.length - texts.length);
		if (++spent.runs > limits.runs) throw new Stop();
		charge((texts.length + writes.length + at.output.files.length) * ARG_COST);
		const skipped = words.slice(0, Math.max(0, words.length - texts.length - 1)).map((word) => word.text);
		const command2 = skipped.indexOf("command");
		const lookup = command2 >= 0 && skipped.slice(command2 + 1).some((text) => /^-[A-Za-z]*[vV][A-Za-z]*$/.test(text));
		const { pipe, files, captured } = at.output;
		sink.run({ program: name, args: texts, writes, output: { into: () => later(pipe), files, captured }, lookup, here }, charge);
		if (SHELLS.has(name)) return shell(args, at);
		switch (name) {
			case "eval":
				return nested([scriptOf(args.map(expanded).join(" ")), ...unread(args)], at);
			case "source":
			case ".":
				return args.length > 0 ? nested(isStdin(texts[0]) ? at.stdin : args[0].feed ?? namedFile(texts[0]), at) : [];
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
				for (const text of texts) if (!text.startsWith("-")) writeTo(text, at.stdin);
				return at.stdin;
			case "":
				return extended ? at.stdin : [];
			default:
				return unfollowed(at);
		}
	}
	function shell(args, at) {
		const texts = args.map((arg2) => arg2.text);
		const { command: inline, scriptFile, operand } = shellProgram(texts);
		if (syntaxOnly(texts.slice(0, operand < 0 ? void 0 : operand))) return [];
		const arg = args[operand];
		let scripts = extended && at.stdin.length === 0 && execStdin ? [DERIVED] : at.stdin;
		if (inline !== null) scripts = arg.feed ?? [scriptOf(inline)];
		else if (scriptFile && !isStdin(arg.text)) scripts = arg.feed ?? namedFile(arg.text);
		const run = () => nested(scripts, inline === null ? { ...at, stdin: [] } : at);
		if (extended && inline === null && scriptFile) return subshell(() => join8([run(), unfollowed(at)]));
		return subshell(run);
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
		if (inline) return subshell(() => nested(inline.feed ?? [scriptOf(inline.text)], at));
		return shell(rest.slice(rest[0]?.text === "-" ? 2 : 1), at);
	}
	function xargs(args, at) {
		const { values, rest } = splitOptions(args, XARGS_VALUED, false);
		const token = values.get("I") ?? values.get("J") ?? values.get("replace");
		const out = child(rest, token?.text ?? "{}", { ...at, stdin: [] });
		return extended ? join8([out, unfollowed(at)]) : out;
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
	function printed(text, args) {
		const rest = mayHold(text, hereSeen);
		return [scriptOf(text.replaceAll("\\n", "\n")), ...rest.length > 0 ? rest : unread(args)];
	}
	function echo(args) {
		const from = args.findIndex((arg) => !/^-[neE]+$/.test(arg.text));
		if (from < 0) return [];
		return printed(args.slice(from).map(expanded).join(" "), args);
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
		return printed(lines.join(""), args);
	}
	function cat(args, at) {
		const files = args.filter((arg) => arg.text === "-" || !arg.text.startsWith("-"));
		return files.length === 0 ? at.stdin : join8(files.map((file) => isStdin(file.text) ? at.stdin : file.feed ?? fromFile(file.text)));
	}
	try {
		script({ written: command }, { stdin: [], depth: 0, output: SCREEN });
		charge(0);
	} catch (error) {
		if (!(error instanceof Stop)) throw error;
		spent.complete = false;
		sink.limit();
	}
	return spent;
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

// src/permission/defer-inert-text.ts
var FILE = String.raw`(?:/tmp/)?[A-Za-z0-9_][\w.-]*(?:/[A-Za-z0-9_][\w.-]*)*`;
var SCRIPT = "echo(?: [A-Za-z0-9_]+)+";
var PIPELINE = `echo (?:${SCRIPT}|'${SCRIPT}') \\| (?:bash|sh)`;
var HEREDOC = new RegExp(String.raw`^cat (?:> ?(?<f1>${FILE}) <<'(?<d1>[A-Z]+)'|<<'(?<d2>[A-Z]+)' > ?(?<f2>${FILE}))\n(?<rest>[\s\S]*)$`);
var HERE_STRING = new RegExp(String.raw`^cat > ?(?<file>${FILE}) <<< ?'[^']*'\n(?<pipeline>${PIPELINE})$`);
var ONLY_PIPELINE = new RegExp(`^${PIPELINE}$`);
var COMMIT = /^git commit(?: -m '[^']*')+$/;
var isShell = (file) => ["bash", "sh"].includes(file.slice(file.lastIndexOf("/") + 1).toLowerCase());
function withoutInertText(command) {
	if (/[\r\0]/.test(command)) return null;
	const text = command.replace(/\n$/, "");
	if (COMMIT.test(text)) return text.includes("`") ? "git commit" : null;
	const string = HERE_STRING.exec(text)?.groups;
	if (string) return isShell(string.file) ? null : `cat > ${string.file}
${string.pipeline}`;
	const heredoc = HEREDOC.exec(text)?.groups;
	if (!heredoc) return null;
	const lines = heredoc.rest.split("\n");
	const end = lines.indexOf(heredoc.d1 ?? heredoc.d2);
	const pipeline = end < 0 ? "" : lines.slice(end + 1).join("\n");
	const file = heredoc.f1 ?? heredoc.f2;
	return ONLY_PIPELINE.test(pipeline) && !isShell(file) ? `cat > ${file}
${pipeline}` : null;
}

// src/permission/defer-candidates.ts
var SHELLS2 = /* @__PURE__ */ new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);
var XARGS_VALUED2 = /* @__PURE__ */ new Set(["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a", "-J", "-S"]);
var MAX_DEPTH2 = 5;
var MAX_SEGMENTS = 5e3;
var BARE_EXPANSION = /^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\([\s\S]*\))$/;
var plain = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
function shellOptions(args) {
	const { operand } = shellProgram(args);
	return args.slice(0, operand < 0 ? void 0 : operand);
}
var runsStdinScript = (args) => readsScriptFromStdin(args) && !syntaxOnly(shellOptions(args));
var ASSIGNMENT = /(^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=(?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\$\((?:[^()]|\([^()]*\))*\)|\\[\s\S]|[^\s;&|()'"\\])*/g;
var redact = (text) => text.replace(ASSIGNMENT, "$1$2=***");
var liveBody2 = (body) => body.replaceAll("\\$", LITERAL_DOLLAR).replaceAll("\\`", "\x01");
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
		i += XARGS_VALUED2.has(word) ? 2 : 1;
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
	if (SHELLS2.has(program)) {
		const script = shellProgram(childArgs).command;
		if (script !== null) scan(plain(script), depth + 1, true, out);
	} else if (program === "eval" && childArgs.length > 0) {
		scan(plain(childArgs.join(" ")), depth + 1, true, out);
	} else if (program === "xargs") {
		if (depth + 1 >= MAX_DEPTH2) out.opaque ??= redact(text);
		else scanXargs(childArgs, depth + 1, out);
	}
}
var PASSTHROUGH = /* @__PURE__ */ new Set(["cat", "tee"]);
var isCarrier = (program) => PASSTHROUGH.has(program) || program === "}";
function reachOf(segments) {
	const out = new Array(segments.length);
	let laterShell = -1;
	let nextReads = false;
	for (let k = segments.length - 1; k >= 0; k--) {
		const { program, args } = programOf(segments[k].words);
		const passes = PASSTHROUGH.has(program);
		const reads = SHELLS2.has(program) && runsStdinScript(args);
		const after = segments[k].piped ? out[k + 1] : void 0;
		const direct = after !== void 0 && nextReads;
		const rewritten = !passes || !direct && after?.rewritten === true;
		out[k] = { shell: direct || after?.shell === true, rewritten, laterShell, rewriters: isCarrier(program) ? 0 : 1 };
		if (reads && segments[k].heredocBodies.length === 0 && segments[k].hereStrings.length === 0) laterShell = k;
		nextReads = reads;
	}
	for (let k = 1; k < out.length; k++) out[k].rewriters += out[k - 1].rewriters;
	return out;
}
function scan(command, depth, nested, out) {
	const whole = command.trim();
	if (whole) out.found.push({ text: whole, source: redact(whole) });
	if (depth >= MAX_DEPTH2) {
		out.opaque ??= redact(whole);
		return;
	}
	for (const body of backtickBodies(command)) scan(body, depth + 1, true, out);
	const segments = readCommand(command);
	if (!segments) {
		for (const part of command.split(/\n|;|&&|\|\||\|/)) {
			const trimmed = part.trim();
			if (trimmed) out.found.push({ text: trimmed, source: redact(trimmed) });
		}
		return;
	}
	if (segments.length > MAX_SEGMENTS) {
		out.opaque ??= redact(whole);
		return;
	}
	const reach = reachOf(segments);
	for (const [at, segment] of segments.entries()) {
		for (const word of [...segment.words, ...segment.writes, ...segment.hereStrings]) {
			for (const body of substitutionBodies(word)) scan(body, depth + 1, true, out);
		}
		segment.heredocBodies.forEach((body, i) => {
			if (!segment.heredocExpands[i]) return;
			const live = liveBody2(body);
			for (const inner of [...substitutionBodies(live), ...backtickBodies(live)]) scan(inner, depth + 1, true, out);
		});
		const own = programOf(segment.words);
		const piped = SHELLS2.has(own.program) && runsStdinScript(own.args) ? { shell: true, rewritten: false } : reach[at];
		const shellAt = !piped.shell && (segment.hereStrings.length > 0 || segment.heredocBodies.length > 0) ? reach[at].laterShell : -1;
		const route = shellAt >= 0 ? { shell: true, rewritten: reach[shellAt - 1].rewriters > (at > 0 ? reach[at - 1].rewriters : 0) } : piped;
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
		if (SHELLS2.has(program)) {
			const script = shellProgram(args).command;
			if (script !== null && !syntaxOnly(shellOptions(args))) scan(plain(script), depth + 1, true, out);
		} else if (program === "eval" && args.length > 0) {
			scan(plain(args.join(" ")), depth + 1, true, out);
		} else if (program === "xargs") {
			scanXargs(args, depth, out);
		}
	}
}
function walk(command, out, extended, limits) {
	const refused = /* @__PURE__ */ new Set();
	walkRuns(command, {
		run({ program, args, lookup }) {
			if (!program || lookup) return;
			const text = plain([program, ...args].join(" "));
			out.found.push({ text, source: redact(text) });
		},
		unreadable(text) {
			if (!extended || text === command || refused.has(text)) return;
			refused.add(text);
			scan(text, 1, true, out);
		},
		derived() {
			out.opaque ??= redact(command.trim());
		},
		limit: () => {
			out.opaque ??= redact(command.trim());
		},
		enter: () => {
		},
		leave: () => {
		}
	}, limits, extended);
}
function commandCandidates(command, limits = LIMITS) {
	const out = { found: [], opaque: null };
	const rest = withoutInertText(command);
	if (rest !== null) out.found.push({ text: command.trim(), source: redact(command.trim()) });
	scan(rest ?? command, 0, false, out);
	walk(command, out, false, limits);
	walk(command, out, true, limits);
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
function headlessDefer(input, ctx = NOOP_CTX, limits) {
	if (!isHeadless()) {
		return outputSilentSuccess();
	}
	const toolName = input.tool_name || "";
	const command = input.tool_input?.command || "";
	const patterns = getDeferPatterns(ctx);
	const { found, opaque } = toolName === "Bash" ? commandCandidates(command, limits) : { found: [{ text: command, source: command }], opaque: null };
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

// src/pretool/destructive-guard.ts
var PROD_ENV = /(?:^|\/)(?:\.env(?:\.[\w-]+)*\.(?:prod|production)(?:\.local)?|(?:prod|production)\.env)$/i;
var plain2 = (text) => text.replaceAll(LITERAL_DOLLAR, "$");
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
	if (SHELLS.has(program) && depth < 2) {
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
	const segments = readCommand(command);
	if (segments === null) {
		const recursive = /\brm\s+(?:\S+\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=\s)/.test(command);
		return recursive && CATASTROPHIC_RM.test(command) ? deny("Recursive delete of the root or home directory") : null;
	}
	let asked = null;
	for (const seg of segments) {
		const verdict = judgeSegment(seg, scope, depth);
		if (verdict?.decision === "deny") return verdict;
		asked ??= verdict;
		const shell = programOf(seg.words);
		if (depth < 2 && SHELLS.has(shell.program) && readsScriptFromStdin(shell.args)) {
			for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(plain2)]) {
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
function judgeRuns(command, scope, extended, limits) {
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
	}, limits, extended);
	return denied ?? asked;
}
function destructiveGuard(input, ctx = NOOP_CTX, limits = LIMITS) {
	let verdict = null;
	if (input.tool_name === "Bash") {
		const cwd = input.cwd || input.project_dir || ctx.projectDir;
		const launch = process.env.CLAUDE_PROJECT_DIR || input.project_dir || cwd;
		const roots = deleteRoots(launch, cwd, input.added_dirs ?? []);
		const command = input.tool_input.command || "";
		const probe = pathProbe();
		verdict = judgeCommand(command, { cwd, roots, probe });
		for (const extended of canExtend(command) ? [false, true] : [false]) {
			if (verdict?.decision === "deny") break;
			const read = judgeRuns(command, { cwd, roots, probe }, extended, limits);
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
var knownKey = (text) => WRITE_SECRET_PATTERNS.find((p) => p.regex.test(text))?.name ?? GUARD_SECRET_PATTERNS.find((p) => new RegExp(p.re.source, p.re.flags.replace("g", "")).test(text))?.name ?? null;
var PRINTERS = /* @__PURE__ */ new Set(["cat", "tee", "base64", "xxd", "od", "hexdump", "rev", "tac"]);
var SCREEN2 = /* @__PURE__ */ new Set(["/dev/stderr", "/dev/stdout", "/dev/tty", "/dev/fd/1", "/dev/fd/2"]);
var SCREEN_FDS = /* @__PURE__ */ new Set(["1", "2"]);
var hidden = (writes) => writes.some((w) => !SCREEN2.has(w));
var printsSecret = (name) => `This prints the secret variable ${name} into the conversation`;
var variablesIn = (word) => [...word.matchAll(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g)].map((m) => m[1] ?? m[2]);
function segmentOnScreen(segments, at) {
	const seg = segments[at];
	const next = segments[at + 1];
	const intoPrinter = seg.piped && next !== void 0 && PRINTERS.has(programOf(next.words).program) && !next.piped && !hidden(next.writes);
	return !(seg.piped && !intoPrinter || hidden(seg.writes));
}
function judgeCommand2(command, depth = 0) {
	const segments = readCommand(command);
	if (segments === null) return null;
	for (const [at, seg] of segments.entries()) {
		const { program, args } = programOf(seg.words);
		const prints = program === "echo" || program === "printf";
		if (prints) {
			const key = knownKey(args.join(" "));
			if (key) return `A literal ${key} is being echoed`;
		}
		if (!segmentOnScreen(segments, at)) continue;
		if (depth < 2 && SHELLS.has(program) && readsScriptFromStdin(args)) {
			for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(asWritten)]) {
				const found = judgeCommand2(text, depth + 1);
				if (found) return found;
			}
		}
		const herePrinted = PRINTERS.has(program) ? seg.hereStrings : [];
		const hereExpanded = PRINTERS.has(program) ? seg.heredocBodies.filter((_, i) => seg.heredocExpands[i]).map((body) => body.replaceAll("\\$", LITERAL_DOLLAR)) : [];
		const printed = prints ? args.flatMap(variablesIn) : program === "printenv" ? args : [...herePrinted, ...hereExpanded].flatMap(variablesIn);
		const name = printed.find((v) => SECRET_VAR.test(v));
		if (name) return printsSecret(name);
	}
	return null;
}
var UNREAD = "This command could not be read in full";
var MAX_NEST = 4;
var until = (limits, end) => ({ ...limits, deadline: end - limits.now() });
function onScreen(writes, output) {
	const files = [...writes, ...output.files].filter((file) => !SCREEN_FDS.has(file));
	if (output.captured || hidden(files)) return false;
	for (const next of output.into()) if (!PRINTERS.has(next)) return false;
	return true;
}
function judgeRun2({ program, args, writes, output, here }) {
	const prints = program === "echo" || program === "printf";
	if (prints) {
		const key = knownKey(args.join(" "));
		if (key) return `A literal ${key} is being echoed`;
	}
	const printed = prints ? args.flatMap(variablesIn) : program === "printenv" ? args : PRINTERS.has(program) ? here.flatMap(variablesIn) : [];
	const name = printed.find((v) => SECRET_VAR.test(v));
	return name && onScreen(writes, output) ? printsSecret(name) : null;
}
function scriptsIn(words) {
	const { program, args } = programOf(words);
	if (SHELLS.has(program)) {
		const { command, operand } = shellProgram(args);
		return command !== null && !syntaxOnly(args.slice(0, operand)) ? [command] : [];
	}
	if (program === "eval") return [args.join(" ")];
	const at = args.findIndex(
		(word) => program === "su" || program === "runuser" ? /^(?:-\w*c|--(?:session-)?command)$/.test(word) : word === "eval" || SHELLS.has(word.replace(/^.*\//, ""))
	);
	if (at < 0) return [];
	if (program === "su" || program === "runuser") return [args[at + 1] ?? ""];
	return program === "find" || program === "xargs" ? scriptsIn(args.slice(at)) : [];
}
function judgeRefused(text, limits, depth, extended) {
	const segments = depth < MAX_NEST ? readCommand(text) : null;
	if (!segments) return UNREAD;
	const end = limits.now() + limits.deadline;
	const { charge } = meter(limits);
	const whole = text.trim();
	for (const [at, seg] of segments.entries()) {
		if (!segmentOnScreen(segments, at)) continue;
		const source = text.slice(seg.start, seg.end);
		const part = segments.length > 1 && source.trim() !== whole;
		let scripts = part ? [source] : scriptsIn(seg.words).map(asWritten);
		if (extended && !part) {
			try {
				scripts = scriptsIn(seg.words).flatMap((script) => readings(script, charge));
			} catch (error) {
				if (!(error instanceof Stop)) throw error;
				return UNREAD;
			}
		}
		for (const script of scripts) {
			const found = judgeRuns2(script, until(limits, end), depth + 1, part, extended);
			if (found) return found.reason;
		}
	}
	return null;
}
function judgeRuns2(command, limits = LIMITS, depth = 0, judgedTop = true, extended = false) {
	const found = {};
	const end = limits.now() + limits.deadline;
	walkRuns(
		command,
		{
			run(run) {
				found.denied ??= judgeRun2(run);
			},
			unreadable(text, output) {
				if (found.denied || !onScreen([], output)) return;
				found.asked ??= (judgedTop && text === command ? null : judgeCommand2(text)) ?? judgeRefused(text, until(limits, end), depth, extended);
			},
			limit: () => found.asked ??= UNREAD,
			enter() {
			},
			leave() {
			}
		},
		limits,
		extended
	);
	const { denied, asked } = found;
	if (denied) return { decision: "deny", reason: denied };
	return asked ? { decision: "ask", reason: asked.startsWith(UNREAD) ? asked : `${UNREAD}: ${asked}` } : null;
}
function secretGuard(input, ctx = NOOP_CTX, limits = LIMITS) {
	const tool = input.tool_name;
	if (tool === "Bash") {
		const command = input.tool_input.command || "";
		const found = judgeCommand2(command);
		let verdict = found ? { decision: "deny", reason: found } : judgeRuns2(command, limits);
		if (verdict?.decision !== "deny" && canExtend(command)) {
			const more = judgeRuns2(command, limits, 0, true, true);
			if (more?.decision === "deny" || !verdict) verdict = more;
		}
		if (!verdict) return outputSilentSuccess();
		ctx.log("secret-guard", `${verdict.decision}: ${verdict.reason}`);
		const advice = `${verdict.reason}. Check it exists with \`test -n "$NAME"\` instead.`;
		return verdict.decision === "deny" ? outputDeny(advice) : outputAsk(advice);
	}
	const path2 = input.tool_input.file_path || "";
	const content = (tool === "Write" ? input.tool_input.content : tool === "Edit" ? input.tool_input.new_string : "") || "";
	if (!content || !path2 || DOCS.has(extname(path2).toLowerCase()) || SKIPPED.test(path2)) return outputSilentSuccess();
	const key = knownKey(content) ?? (PEM_HEADER.test(content) ? "private key block" : ASSIGNMENT2.test(content) ? "secret assignment" : null);
	if (!key) return outputSilentSuccess();
	ctx.log("secret-guard", `deny: ${key} in ${path2}`);
	return outputDeny(`Secret detected in file content (${key}): ${path2}. Use an environment variable or a secret manager.`);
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
var netcatExec = (text) => {
	const name = /\b(?:nc|ncat|netcat)\b/i.exec(text);
	return name !== null && /\s-e\b/i.test(text.slice(name.index + name[0].length));
};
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
		re: { test: netcatExec },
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
				baseCandidates(),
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
			baseCandidates(),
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
	const governs = quoteGovernor(raw);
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
			if (governs(seg, cmdStart, i)) {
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
		let cached;
		const outer = () => {
			if (cached === void 0) cached = resolveCwdCandidates(prefix, baseCandidates(), blanked);
			return cached;
		};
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
function quoteGovernor(raw) {
	let scanned = 0;
	let start = -1;
	let possible = false;
	return (seg, cmdStart, end) => {
		if (start !== cmdStart) {
			start = scanned = cmdStart;
			possible = false;
		}
		possible ||= /su|runuser/i.test(raw.slice(scanned, end));
		scanned = end;
		return execGovernsQuote(seg, possible ? raw.slice(start, end) : null);
	};
}
function execGovernsQuote(seg, simpleCmd) {
	const p = seg.slice(-200);
	return /\beval\s*$/i.test(p) || /\b(?:ba|z|k|da)?sh\b[^\n]{0,120}\s-[A-Za-z]*c\b\s*$/i.test(p) || simpleCmd !== null && suRunuserGovernsExecutedQuote(simpleCmd) || /\bpython[0-9.]*\b[^\n]{0,120}\s-c\b\s*$/i.test(p) || /\b(?:node|perl|ruby)\b[^\n]{0,120}\s-e\b\s*$/i.test(p) || /\bphp\b[^\n]{0,120}\s-r\b\s*$/i.test(p);
}
function egressDenyScanView(raw) {
	let out = "";
	const governs = quoteGovernor(raw);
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
			if (governs(seg, cmdStart, i)) out += ` ${content} `;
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
	if (scanFetcherInterpreterPipes(raw, () => baseCandidates)) {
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
import { lstatSync, readdirSync, readFileSync as readFileSync4, realpathSync as realpathSync2, statSync as statSync4 } from "node:fs";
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
var MAX_TEXT_BYTES = 1024 * 1024;
function readTextPath(path2) {
	const stat = statSync4(path2, { throwIfNoEntry: false });
	if (stat === void 0) return null;
	if (!stat.isFile() || stat.size > MAX_TEXT_BYTES) throw new Error(`not a small regular file: ${path2}`);
	return readFileSync4(path2, "utf8");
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
var DYNAMIC = "\x01";
function baseName2(word) {
	return word.slice(word.lastIndexOf("/") + 1);
}
function isDynamicWord(word) {
	return word.includes(DYNAMIC) || /[$`]/.test(word);
}
var SHELL_KEYWORDS = /* @__PURE__ */ new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "}", "esac", "fi", "done"]);
var SHELLS3 = "bash|sh|zsh|dash|ksh";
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
var IFS_SENT = "\x05";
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
var NAMEREF = "\x02";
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
	const segments = [];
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
		segments.push({ text: seg, conditional: cond || blockDepth > 0 || inCase || bodyKw });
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
	return segments;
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
	const re = new RegExp(`(?:^|[^\\w/-])(?:${SHELLS3})((?:\\s+-[a-zA-Z]+)*?)\\s+-[a-zA-Z]*c\\s+(?:"([^"]*)"|'([^']*)'|(\\S+))`, "g");
	for (const m of command.matchAll(re)) bodies.push(m[2] ?? m[3] ?? m[4] ?? "");
	return bodies;
}
function nestedScripts(text) {
	const scripts = [];
	for (const words of lexCommands(text)) {
		let sawEval = false;
		let sawNpm = false;
		for (let k = 0; k < words.length; k++) {
			const name = baseName2(words[k]);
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
var HEREDOC_RAW = "\x04";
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
	const readings2 = readAllWays(command);
	lastReadings = { command, readings: readings2 };
	return readings2;
}
var lastReadings;
var MAY_BE_DYNAMIC = /[$`{]/;
function readAllWays(command) {
	if (command.length > PARSE_MAX_CHARS) throw new ParseBudgetExceeded();
	const readings2 = [];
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
		readings2.push(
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
	return readings2;
}
function npmCiMentionDirs(command, cwd, home = process.env.HOME ?? "", realpath, isDirectory) {
	const words = shellWord(command).split(/[\s;&|()`]+/).filter(Boolean);
	const npmAt = words.findIndex((w) => baseName2(w) === "npm");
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
			const wrapper = baseName2(w);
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
			const commandIsNpm = tokens.length > 0 && baseName2(tokens[0]) === "npm";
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
		const npmAt = words.findIndex((w) => baseName2(w) === "npm");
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

// src/pretool/bash/bun-install-symlink-guard.ts
import { basename as basename3, dirname as dirname5, join as join7, relative, resolve as resolve4 } from "node:path";
var HOOK_NAME4 = "bun-install-symlink-guard";
var DEFAULT_DEPS2 = { isSymlink: isSymlinkPath, isDirectory: isDirPath, realpath: realpathPath, readText: readTextPath, listSubdirs, env: process.env };
var SUBCOMMANDS = /* @__PURE__ */ new Map([
	["install", "install"],
	["i", "install"],
	["ci", "install"],
	["add", "add"],
	["a", "add"],
	["update", "update"],
	["up", "update"],
	["remove", "remove"],
	["rm", "remove"],
	["r", "remove"],
	["uninstall", "remove"]
]);
var FLAGS = /* @__PURE__ */ new Set([
	"--silent",
	"--quiet",
	"--verbose",
	"--no-progress",
	"--no-summary",
	"--no-cache",
	"--no-verify",
	"--no-save",
	"--offline",
	"--prefer-offline",
	"--ignore-scripts",
	"--force",
	"-f",
	"-y",
	"--yarn",
	"--save-text-lockfile"
]);
var FROZEN = /* @__PURE__ */ new Set(["--production", "--prod", "-p", "--frozen-lockfile"]);
var KIND_FLAGS = {
	install: /* @__PURE__ */ new Set([...FROZEN, "-d", "-D", "--dev", "-E", "--exact", "--optional", "--peer"]),
	add: /* @__PURE__ */ new Set(["-d", "-D", "--dev", "-E", "--exact", "--optional", "--peer", "--trust", "--only-missing"]),
	remove: /* @__PURE__ */ new Set(),
	update: /* @__PURE__ */ new Set(["--latest"])
};
var HARMLESS = /* @__PURE__ */ new Set(["echo", "pwd", "true", ":", "date", "sleep", "export"]);
var HARMLESS_GIT = /* @__PURE__ */ new Set(["pull", "fetch", "status", "log", "branch", "checkout", "switch", "add", "commit", "push", "merge", "rebase"]);
var ANSWERS = /* @__PURE__ */ new Set(["test", "[", "grep", "ls", "cat", "head", "tail", "wc"]);
var ANSWERS_GIT = /* @__PURE__ */ new Set(["rev-parse", "show"]);
var isPlain = (w) => /^(?:[^\s'"\\$`*?[{]|'[^']*'|"[^"\\$`]*")+$/.test(w.raw) && w.value !== "" && (w.raw[0] !== "~" || /^~(\/[^'"]*)?$/.test(w.raw));
var isInert = (w) => w.subs.length === 0 && !/\$(\(|\[|\{(?!\w+\}))/.test(w.raw);
var isAssignment = (w) => /^[A-Za-z_]\w*\+?=/.test(w.raw);
var keepsPath = (raw) => !/['\\]/.test(raw) && /\$PATH(?!\w)/.test(raw);
var isSafeAssignment = (w) => /^(?!BUN_|NPM_CONFIG_|XDG_)\w+=(?!\()/i.test(w.raw) && isAssignment(w) && (!/^PATH=/i.test(w.raw) || keepsPath(w.raw));
var dependsOn = (manifest, fields) => fields.flatMap((field) => Object.keys(manifest[field] ?? {}).filter((name) => field !== "peerDependencies" || manifest.peerDependenciesMeta?.[name]?.optional !== true));
var CONFIG_KEYS = /dry-?run|(?<![\w-])(production|dev|omit|optional|peer)(?![\w/-])/i;
var hasName = (manifest) => typeof manifest.name === "string" && manifest.name !== "";
var isSkipped = (segment) => segment[0] === "." || segment === "node_modules";
function workspaceGlobs(manifest) {
	const list = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages ?? [];
	const globs = list.map((glob) => {
		const path2 = glob.replace(/^\.\//, "").replace(/\/$/, "");
		const dir = path2.replace(/(^|\/)\*\*?$/, "");
		return { path: path2, dir, wild: path2.slice(dir.length).replace("/", "") };
	});
	return globs.some(({ path: path2, dir }) => /[*?[{!\\]/.test(dir) || path2.split("/").some((part) => /^\.{0,2}$/.test(part))) ? null : globs;
}
function isMember(manifest, path2) {
	const globs = workspaceGlobs(manifest);
	if (globs === null) return null;
	const matches = globs.flatMap(({ dir, wild }) => {
		if (path2 === dir) return wild === "*" ? [] : [true];
		const rest = path2.startsWith(dir && `${dir}/`) ? path2.slice(dir ? dir.length + 1 : 0).split("/") : [];
		return wild === "**" && rest.length > 0 || wild === "*" && rest.length === 1 ? [!rest.some(isSkipped)] : [];
	});
	return matches.length === 0 ? false : matches.includes(true) || null;
}
function hasMember(manifest, root, deps) {
	const paths = (workspaceGlobs(manifest) ?? []).slice(0, 16).flatMap(({ dir, wild }) => wild === "" ? [dir] : deps.listSubdirs(join7(root, dir)).filter((name) => !isSkipped(name)).slice(0, 64).map((name) => join7(dir, name)));
	return paths.some((path2) => hasName(JSON.parse(deps.readText(join7(root, path2, "package.json")) ?? "{}")));
}
function writeDir(from, kind, packages, frozen, home, deps) {
	const manifestAbove = (start) => {
		for (let dir = start; ; dir = dirname5(dir)) {
			const text = deps.readText(join7(dir, "package.json"));
			if (text !== null) return { dir, manifest: JSON.parse(text) };
			if (dir === dirname5(dir)) return null;
		}
	};
	const own = manifestAbove(from);
	if (own === null) return null;
	let above = own.dir === dirname5(own.dir) ? null : manifestAbove(dirname5(own.dir));
	while (above !== null && above.manifest.workspaces === void 0) above = above.dir === dirname5(above.dir) ? null : manifestAbove(dirname5(above.dir));
	const member = above === null ? false : isMember(above.manifest, relative(above.dir, own.dir));
	if (member === null || member && !hasName(own.manifest)) return null;
	const listed = dependsOn(own.manifest, ["dependencies", "optionalDependencies", "peerDependencies", ...frozen ? [] : ["devDependencies"]]);
	const named = packages.map((name) => name.replace(/(?!^)@.*$/, ""));
	const writes = kind === "add" || (kind !== "install" && named.length > 0 ? named.every((name) => listed.includes(name)) : member || listed.length > 0 || hasMember(own.manifest, own.dir, deps));
	if (!writes) return null;
	const root = member && above !== null ? above.dir : own.dir;
	const configs = [from, root].flatMap((dir) => [join7(dir, "bunfig.toml"), join7(dir, ".npmrc")]);
	for (const dir of [home, deps.env.XDG_CONFIG_HOME]) if (dir) configs.push(join7(dir, ".bunfig.toml"), join7(dir, ".npmrc"));
	if (deps.env.NPM_CONFIG_USERCONFIG) configs.push(deps.env.NPM_CONFIG_USERCONFIG);
	return configs.some((path2) => CONFIG_KEYS.test(deps.readText(path2) ?? "")) ? null : root;
}
function linkedWrite(command, cwd, deps) {
	if (/\|&|&>>/.test(command)) return null;
	const start = deps.realpath(cwd);
	const tree = readTree(command);
	if (start === null || tree.kind !== "ok") return null;
	const cdpath = Boolean(deps.env.CDPATH) || command.includes("CDPATH");
	const home = /(?<!\$)HOME/.test(command) ? null : deps.env.HOME;
	let at = { logical: cwd, physical: start };
	let [runs, orSafe, gitRan] = [true, false, false];
	let found = null;
	let probes = 64;
	const enter = (path2, tilde) => {
		if (path2 === "" || probes-- <= 0 || tilde && !home) return null;
		const to = tilde ? home + path2.slice(1) : path2;
		const logical = resolve4(at.logical, to);
		const physical = deps.realpath(to[0] === "/" ? to : `${at.physical}/${to}`);
		if (deps.realpath(logical) !== physical) return null;
		return physical !== null && deps.isDirectory(physical) ? { logical, physical } : "missing";
	};
	const canWrite = (to) => {
		const path2 = resolve4(at.logical, to.value);
		const opens2 = deps.isDirectory(dirname5(path2)) === true && deps.isDirectory(path2) !== true;
		return isPlain(to) && to.raw[0] !== "~" && opens2 && !/^(package\.json|\.?bunfig\.toml|\.npmrc|node_modules)$/.test(basename3(path2));
	};
	const opens = ({ op, target, fd }) => {
		if (fd?.[0] === "{") return false;
		if (op === ">&" || op === "<&") return /^[012]$/.test(target.raw);
		return target.raw === "/dev/null" || [">", ">>", ">|", "&>"].includes(op) && canWrite(target);
	};
	const bun = (args) => {
		if (args[0]?.raw === "test") runs = false;
		if (/^(test|--version|-v)$/.test(args[0]?.raw ?? "")) return true;
		if (home === null || !args.every(isPlain) || probes-- <= 0) return false;
		let kind;
		let into;
		let frozen = false;
		const packages = [];
		for (let i = 0; i < args.length; i++) {
			const word = args[i].value;
			if (word.startsWith("--cwd=") && into === void 0) into = enter(word.slice(6), false);
			else if (word === "--cwd" && kind !== void 0 && into === void 0 && i + 1 < args.length) into = enter(args[++i].value, args[i].raw[0] === "~");
			else if (word[0] !== "-" && kind === void 0) {
				kind = SUBCOMMANDS.get(word);
				if (kind === void 0) return false;
			} else if (word[0] !== "-") packages.push(word);
			else if (word !== "--silent" && !(kind !== void 0 && (FLAGS.has(word) || KIND_FLAGS[kind].has(word)))) return false;
			else frozen ||= FROZEN.has(word);
		}
		if (kind === "install" && packages.length > 0) kind = "add";
		if (kind === void 0 || into === null || into === "missing") return false;
		if (packages.length > 0 ? frozen : kind === "add" || kind === "remove") return false;
		const root = writeDir((into ?? at).physical, kind, packages, frozen, home, deps);
		if (root === null) return false;
		const modules = join7(root, "node_modules");
		if (runs && deps.isSymlink(modules) && deps.isDirectory(modules) === true) found ??= modules;
		return true;
	};
	const cd = (args) => {
		if (!runs || args.length !== 1 || !isPlain(args[0]) || args[0].value[0] === "-") return false;
		if (cdpath && !/^(\/|~|\.\.?(\/|$))/.test(args[0].raw)) return false;
		const to = enter(args[0].value, args[0].raw[0] === "~");
		if (to === null || to === "missing" && gitRan) return false;
		if (to === "missing") runs = false;
		else at = to;
		return true;
	};
	const run = ({ words, group, definition, redirects }, pipedIn, piped, separator) => {
		if (definition !== void 0 || !redirects.every(opens) || !words.every(isInert)) return false;
		if (group !== void 0) {
			if (group.kind !== "(") return false;
			const outer = { at, runs };
			const known = walk2(group.list);
			at = outer.at;
			runs &&= outer.runs;
			return known;
		}
		const split = words.findIndex((w) => !isAssignment(w));
		const [name, ...args] = split === -1 ? [] : words.slice(split);
		if (!words.slice(0, split === -1 ? void 0 : split).every(isSafeAssignment)) return false;
		if (name === void 0) return words.length > 0;
		if (!isPlain(name)) return false;
		if (ANSWERS.has(name.value)) {
			if (!pipedIn || name.value === "grep" || !args.every((w) => /^(-\w+|\d+)$/.test(w.raw))) runs = false;
			return true;
		}
		switch (name.value) {
			case "bun":
				return bun(args);
			case "cd":
				return !piped && cd(args);
			case "exit":
				return !piped && separator === "||" && orSafe;
			case "printf":
				return args[0]?.raw[0] !== "-";
			case "tee":
				return pipedIn && args.every((w) => w.raw === "-a" || canWrite(w));
			case "export":
				return args.every(isSafeAssignment);
			case "git":
				gitRan = true;
				if (!ANSWERS_GIT.has(args[0]?.raw ?? "")) return HARMLESS_GIT.has(args[0]?.raw ?? "");
				runs = false;
				return true;
			default:
				return HARMLESS.has(name.value);
		}
	};
	const walk2 = (list) => {
		const base = runs;
		let separator = "";
		for (const [n, { commands, prefixes, separator: next }] of list.entries()) {
			if (separator === "||") [orSafe, runs] = [runs, false];
			else if (separator !== "&&") {
				runs = base;
				if (list.slice(n).find((p) => p.separator !== "&&" && p.separator !== "||")?.separator === "&") return false;
			}
			if (prefixes?.length) return false;
			const earlier = found;
			for (const [i, one] of commands.entries()) {
				if (run(one, i > 0, commands.length > 1, separator)) continue;
				if (commands.length > 1) found = earlier;
				return false;
			}
			separator = next;
		}
		return true;
	};
	walk2(tree.list);
	return found;
}
function bunInstallSymlinkGuard(input, ctx = NOOP_CTX, deps = DEFAULT_DEPS2) {
	const command = input.tool_input?.command;
	if (typeof command !== "string" || !command.includes("bun")) return outputSilentSuccess();
	let modules = null;
	try {
		modules = linkedWrite(command, input.cwd || ctx.projectDir, deps);
	} catch (err) {
		ctx.log(HOOK_NAME4, `could not read the command, a package.json or a config file, allowed: ${String(err)}`);
	}
	if (modules === null) return outputSilentSuccess();
	ctx.log(HOOK_NAME4, `denied bun install through symlinked ${modules}`);
	return outputDeny(
		`bun may write into the shared tree: ${modules} is a symlink, and bun writes through it into the linked tree (the main repository in a reclaimed worktree) and repoints its workspace links at this one. Run unlink on ${modules} first (it removes only the link), then run the bun command again.`
	);
}

// src/pretool/guards.ts
var GUARDS = [
	{ name: "secret-guard", fn: secretGuard, bashOnly: false },
	{ name: "destructive-guard", fn: destructiveGuard, bashOnly: false },
	{ name: "network-egress-guard", fn: networkEgressGuard, bashOnly: true },
	{ name: "npm-ci-symlink-guard", fn: (input, ctx) => npmCiSymlinkGuard(input, ctx), bashOnly: true },
	{ name: "bun-install-symlink-guard", fn: (input, ctx) => bunInstallSymlinkGuard(input, ctx), bashOnly: true },
	{ name: "headless-defer", fn: headlessDefer, bashOnly: true }
];
var check = new Script("judge()");
var WALK_TIMEOUT_REASON = `A shell walk reached its ${LIMITS.deadline} ms CPU limit.`;
var TIMEOUT = new Error("guard time budget");
var wallTimeout = () => outputDeny("The watchdog stopped the security checks at the elapsed time limit.");
function guards(input, ctx = NOOP_CTX, budgetMs = 2e3, wallMs = 8e3) {
	if (wallMs < 1) return wallTimeout();
	const wallEnd = performance.now() + wallMs;
	try {
		const end = LIMITS.now() + budgetMs;
		let walkTimedOut = false;
		const limits = {
			...LIMITS,
			now() {
				const cpu = LIMITS.now();
				if (cpu >= end) throw TIMEOUT;
				return cpu;
			},
			onTimeout() {
				walkTimedOut = true;
			}
		};
		const result = check.runInNewContext({ judge: () => judge(input, ctx, limits) }, { timeout: Math.floor(wallMs) });
		limits.now();
		if (performance.now() >= wallEnd) return wallTimeout();
		const decision = result.hookSpecificOutput?.permissionDecision;
		if (!walkTimedOut || decision === "deny") return result;
		return decision === "defer" ? outputDefer(WALK_TIMEOUT_REASON) : outputAsk(WALK_TIMEOUT_REASON);
	} catch (error) {
		if (error === TIMEOUT) return outputDeny(`The security checks reached their shared ${budgetMs} ms CPU limit.`);
		if (error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return wallTimeout();
		return outputDeny("The security checks could not run. The command was blocked.");
	}
}
function judge(input, ctx, limits) {
	if (input.tool_name === "Bash" && typeof input.tool_input?.command !== "string") {
		return outputDeny("This Bash call has no command text, so the security check could not run. Blocked because a check that cannot decide must not allow the call.");
	}
	let deferred = null;
	let asked = null;
	for (const guard of GUARDS) {
		if (guard.bashOnly && input.tool_name !== "Bash") continue;
		limits.now();
		try {
			const result = guard.fn(input, ctx, limits);
			const decision = result.hookSpecificOutput?.permissionDecision;
			if (decision === "deny") return result;
			if (decision === "defer") deferred ??= result;
			if (decision === "ask") asked ??= result;
		} catch (error) {
			if (error === TIMEOUT) throw error;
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

// src/entries/pretool.ts
function elicitationGuardFailClosed(input, ctx = NOOP_CTX) {
	try {
		return elicitationGuard(input, ctx);
	} catch (error) {
		return outputElicitationBlock(`The elicitation check could not run (${error instanceof Error ? error.message : String(error)}), so the form was declined.`);
	}
}
var commandGuardIds = {
	PreToolUse: "pretool/guards",
	PreSkillShellCommand: "pretool/guards"
};
var hooks = {
	"pretool/guards": guards,
	"elicitation/elicitation-guard": elicitationGuardFailClosed
};
function getHook(name) {
	return hooks[name];
}
function listHooks() {
	return Object.keys(hooks);
}
export {
	WALK_TIMEOUT_REASON,
	buildContext,
	commandGuardIds,
	getHook,
	hooks,
	listHooks
};
