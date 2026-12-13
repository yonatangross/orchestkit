// The skill files the agent-skills discovery index links to, read from
// src/skills at build time. app/agent-skill-files/[name]/[...path]/route.ts
// prerenders every file listed here (served at /.well-known/agent-skills/
// <name>/<path> through a rewrite in next.config.mjs), so a deploy serves the
// bytes of its own commit and nothing is copied into git.
//
// SKILL.md digests in lib/generated/skills-data.ts are computed from the same
// src/skills files by scripts/generate-docs-data.js, and CI's drift gate keeps
// that generated file in step with src/; enforced end to end by
// __tests__/agent-skills-digest.test.ts, which hashes what the route returns.

import fs from "node:fs";
import path from "node:path";
import { SKILLS } from "@/lib/generated/skills-data";

// docs/site is the working directory for next build, next dev and vitest.
export const SKILLS_ROOT = path.resolve(process.cwd(), "..", "..", "src", "skills");

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Published skill name to its directory under src/skills. */
export function skillDirs(): Map<string, string> {
	const out = new Map<string, string>();
	for (const [dir, meta] of Object.entries(SKILLS)) {
		if (SKILL_NAME_RE.test(meta.name)) out.set(meta.name, dir);
	}
	return out;
}

// Dotfiles and Python caches are not part of a skill (the generator's
// scanFolderStructure skips them too). Symlinks are not followed.
function skip(name: string): boolean {
	return (
		name.startsWith(".") ||
		name === "__pycache__" ||
		name.endsWith(".pyc") ||
		name.endsWith(".pyo")
	);
}

/** Every servable file of one skill, as path segments relative to its dir. */
export function skillFiles(dir: string): string[][] {
	const root = path.join(SKILLS_ROOT, dir);
	const out: string[][] = [];
	const walk = (abs: string, rel: string[]) => {
		for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
			if (skip(entry.name)) continue;
			const next = [...rel, entry.name];
			if (entry.isDirectory()) walk(path.join(abs, entry.name), next);
			else if (entry.isFile()) out.push(next);
		}
	};
	walk(root, []);
	return out.sort((a, b) => a.join("/").localeCompare(b.join("/")));
}

/**
 * The bytes of one published file, or null when the name or path is not a
 * listed skill file. Resolves inside the skill directory only.
 */
export function readSkillFile(name: string, segments: string[]): Buffer | null {
	const dir = skillDirs().get(name);
	if (!dir) return null;
	if (segments.some((s) => s === "" || s === "." || s === ".." || skip(s))) return null;
	const root = path.join(SKILLS_ROOT, dir);
	const abs = path.resolve(root, ...segments);
	if (!abs.startsWith(`${root}${path.sep}`)) return null;
	try {
		const stat = fs.lstatSync(abs);
		return stat.isFile() ? fs.readFileSync(abs) : null;
	} catch {
		return null;
	}
}

// Shared by the index and the files it digests (by construction, one value):
// both revalidate on every use, so a cache never pairs a digest from one
// release with a file from another.
export const SKILL_ARTIFACT_CACHE = "public, max-age=0, must-revalidate";

const TYPES: Record<string, string> = {
	md: "text/markdown; charset=utf-8",
	json: "application/json; charset=utf-8",
	yaml: "text/yaml; charset=utf-8",
	yml: "text/yaml; charset=utf-8",
};

/** Served as text: an HTML template or script is data here, never a page. */
export function skillFileType(segments: string[]): string {
	const ext = segments.at(-1)?.split(".").pop()?.toLowerCase() ?? "";
	return TYPES[ext] ?? "text/plain; charset=utf-8";
}
