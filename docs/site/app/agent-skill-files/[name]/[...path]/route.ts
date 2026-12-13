import {
	readSkillFile,
	SKILL_ARTIFACT_CACHE,
	skillDirs,
	skillFiles,
	skillFileType,
} from "@/lib/agent-skill-files";

// Every file of every published skill, prerendered at build time from
// src/skills and served at /.well-known/agent-skills/<name>/<path> through a
// rewrite in next.config.mjs. SKILL.md here is the artifact the agent-skills
// index (app/api/well-known/agent-skills) points at and digests; the files
// beside it make SKILL.md's relative links (rules/x.md) resolve.
// dynamicParams=false: a path that was not prerendered is a 404, and nothing
// reads the filesystem at request time.
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
	const params: { name: string; path: string[] }[] = [];
	for (const [name, dir] of skillDirs()) {
		for (const segments of skillFiles(dir)) params.push({ name, path: segments });
	}
	return params;
}

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ name: string; path: string[] }> },
) {
	const { name, path } = await params;
	const bytes = readSkillFile(name, path);
	if (!bytes) return new Response("Not found\n", { status: 404 });
	return new Response(new Uint8Array(bytes), {
		headers: {
			"Content-Type": skillFileType(path),
			// The index and these files must change together across a release,
			// or a client verifies an old file against a new digest. Downstream
			// caches revalidate every time; Vercel's CDN still caches per deploy.
			"Cache-Control": SKILL_ARTIFACT_CACHE,
		},
	});
}
