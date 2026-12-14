// Run from docs/site after next build. Exercise the public rewrites and the
// production server, including the index, without following redirects.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import next from "next";

const { routes } = JSON.parse(readFileSync(".next/prerender-manifest.json", "utf8"));
const app = next({ dev: false });
const server = createServer(app.getRequestHandler());
try {
	await app.prepare();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const origin = `http://127.0.0.1:${server.address().port}`;
	async function get(path) {
		const response = await fetch(origin + path, {
			redirect: "manual",
			signal: AbortSignal.timeout(10_000),
		});
		assert.equal(response.status, 200, path);
		return response;
	}

	const base = "/.well-known/agent-skills";
	const { skills } = await (await get(base + "/index.json")).json();
	assert.ok(skills.length > 0, "empty discovery index");
	for (const { name, url, digest } of skills) {
		assert.equal(url, `${base}/${name}/SKILL.md`);
		assert.ok(routes[`/agent-skill-files/${name}/SKILL.md`], `missing prerender for ${url}`);
		const bytes = await (await get(url)).arrayBuffer();
		const hash = createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
		assert.equal("sha256:" + hash, digest, url);
	}
	console.log(`Verified ${skills.length} prerendered skill URLs and digests over HTTP`);
} catch (error) {
	// Next installs an uncaught exception handler. Explicitly fail the CI step.
	console.error(error);
	process.exitCode = 1;
} finally {
	server.close();
	await app.close();
}
