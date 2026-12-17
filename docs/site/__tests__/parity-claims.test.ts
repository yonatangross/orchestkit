// Comments that claim cross-file parity must be backed by something that fails
// when the claim stops being true (#3713, rule: .claude/rules/parity-claims.md).
//
// Two halves, because the issue had two failure shapes:
//
//   1. A claim about the outside world that the repo itself contradicts. The
//      constants.ts comment said "there is no public npm SDK" while llms.txt
//      advertised the npm CLI. The assertion below ties SAME_AS (the entity
//      links the comment explains) to the package URLs llms.txt advertises, so
//      the two cannot disagree without this test failing.
//   2. A claim of sameness with no named check. The scan reads every comment in
//      docs/site/{app,lib,components}, finds the trigger phrases, and requires
//      the same comment to name its enforcement or say that nothing checks it.
//      KNOWN_UNENFORCED is the backlog, one entry per claim. It only shrinks:
//      fix the claim and delete its entry, never add one to land a change.
//
// The src/, scripts/ and bin/ comments were swept by hand under #3713; this scan does
// not read them.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SAME_AS } from "@/lib/constants";

const SITE_ROOT = resolve(__dirname, "..");
const SCANNED_DIRS = ["app", "lib", "components"];
const SKIP_DIRS = new Set(["generated", "node_modules"]);

// Phrases that assert two places are the same.
const CLAIM =
	/\b(kept in sync|keep(?:s)? in sync|in lockstep|never drift|can never drift|must match|identical to|same (?:list|set|keys|values|map) as|(?:is|are) a mirror of|mirror of)\b/i;

// What counts as naming an enforcement: a test file, "enforced/pinned/checked/
// asserted by", a generator or script path, or an explicit "nothing checks".
const ENFORCEMENT =
	/\b[\w.-]+\.test\.tsx?\b|\b(?:enforced|pinned|checked|asserted|guarded|verified) by\b|\bscripts\/[\w./-]+|\bgenerated (?:by|from|at)\b|\bderived from\b|\bnothing (?:checks|enforces)\b|\bnot enforced\b|\bno test\b|\bby construction\b/i;

// Claims that exist today without a named check, "file :: first 60 chars of the
// claim line". Each is a real gap, not an approved exception.
const KNOWN_UNENFORCED: readonly string[] = [];

type Claim = { key: string; file: string; line: number; block: string };

function walk(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		if (SKIP_DIRS.has(name)) continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) out.push(...walk(full));
		else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(full);
	}
	return out;
}

const isComment = (line: string) => /^\s*(\/\/|\/\*|\*)/.test(line);

function findClaims(): Claim[] {
	const claims: Claim[] = [];
	for (const dir of SCANNED_DIRS) {
		for (const file of walk(join(SITE_ROOT, dir))) {
			const lines = readFileSync(file, "utf8").split("\n");
			for (let i = 0; i < lines.length; i++) {
				if (!isComment(lines[i]) || !CLAIM.test(lines[i])) continue;
				let start = i;
				while (start > 0 && isComment(lines[start - 1])) start--;
				let end = i;
				while (end + 1 < lines.length && isComment(lines[end + 1])) end++;
				const rel = relative(SITE_ROOT, file);
				claims.push({
					key: `${rel} :: ${lines[i].trim().slice(0, 60)}`,
					file: rel,
					line: i + 1,
					block: lines.slice(start, end + 1).join("\n"),
				});
			}
		}
	}
	return claims;
}

describe("parity claims in docs/site comments", () => {
	const claims = findClaims();

	it("finds claims to check (a scan that matches nothing proves nothing)", () => {
		expect(claims.length).toBeGreaterThan(0);
	});

	it("every claim names its enforcement, or is a known gap", () => {
		const unenforced = claims
			.filter((c) => !ENFORCEMENT.test(c.block))
			.filter((c) => !KNOWN_UNENFORCED.includes(c.key));
		expect(
			unenforced.map((c) => `${c.file}:${c.line}`),
			"a comment claims parity but names no test, script or generator that checks it. Name the check, say nothing checks it, or delete the claim (.claude/rules/parity-claims.md)",
		).toEqual([]);
	});

	it("the known-gap list holds no stale entries", () => {
		const live = new Set(
			claims.filter((c) => !ENFORCEMENT.test(c.block)).map((c) => c.key),
		);
		const stale = KNOWN_UNENFORCED.filter((k) => !live.has(k));
		expect(stale, "claim fixed or removed: delete its KNOWN_UNENFORCED entry").toEqual([]);
	});
});

describe("the DID document and the signature directory share one key", () => {
	// app/api/well-known/did/route.ts says its key is the SAME key as the RFC 9421
	// directory's and that both routes are swapped together. Until this test the
	// comment named a did.test.ts that never existed.
	type Jwk = { x?: string; kid?: string };

	it("publishes the same x and kid in both", async () => {
		const sigRes = (await import("@/app/api/well-known/http-message-signatures-directory/route")).GET();
		const didRes = (await import("@/app/api/well-known/did/route")).GET();
		const sigKey = ((await sigRes.json()) as { keys: Jwk[] }).keys[0];
		const didKey = (
			(await didRes.json()) as { verificationMethod: { publicKeyJwk: Jwk }[] }
		).verificationMethod[0].publicKeyJwk;
		expect(sigKey.x, "directory key has no x").toBeTruthy();
		expect(didKey.x).toBe(sigKey.x);
		expect(didKey.kid).toBe(sigKey.kid);
	});
});

describe("the DID document and the ai-catalog name the same host identity", () => {
	// app/api/well-known/did/route.ts builds its did:web id with a copy of the
	// HOST_ID expression in lib/discovery.ts. The comment claimed the two never
	// name different identities and named no check; this is the check.
	it("publishes the id the catalog host identifier points at", async () => {
		const did = (await (await import("@/app/api/well-known/did/route")).GET().json()) as {
			id: string;
		};
		const { discoveryResponse } = await import("@/lib/discovery");
		const catalog = (await discoveryResponse("catalog").json()) as {
			host: { identifier: string; trustManifest: { identity: string } };
		};
		expect(did.id).toBe(catalog.host.identifier);
		expect(did.id).toBe(catalog.host.trustManifest.identity);
	});
});

describe("the hero poster frames the factory the way the canvas does", () => {
	// app/global.css says its poster transform mirrors PORTRAIT_FILL and
	// PORTRAIT_ANCHOR_Y in components/world/factory-ride.tsx. Compare the numbers.
	it("uses the same scale and vertical anchor", () => {
		const ride = readFileSync(resolve(SITE_ROOT, "components/world/factory-ride.tsx"), "utf8");
		const css = readFileSync(resolve(SITE_ROOT, "app/global.css"), "utf8");
		const fill = ride.match(/const PORTRAIT_FILL = ([\d.]+);/)?.[1];
		const anchor = ride.match(/const PORTRAIT_ANCHOR_Y = ([\d.]+);/)?.[1];
		expect(fill, "PORTRAIT_FILL not found in factory-ride.tsx").toBeTruthy();
		expect(anchor, "PORTRAIT_ANCHOR_Y not found in factory-ride.tsx").toBeTruthy();
		const posterRule = css.slice(css.indexOf("Same values as PORTRAIT_FILL"));
		expect(posterRule).toContain(`transform: scale(${fill})`);
		expect(posterRule).toContain(`transform-origin: center ${Math.round(Number(anchor) * 100)}%`);
	});
});

// Exact hostname to registry name. The lookup returns a value from this fixed
// table, never the input, and never matches a substring of the URL.
const REGISTRY_BY_HOSTNAME: Readonly<Record<string, "npm" | "pypi">> = {
	"www.npmjs.com": "npm",
	"registry.npmjs.org": "npm",
	"pypi.org": "pypi",
};

function registryOf(value: string): "npm" | "pypi" | undefined {
	let hostname: string;
	try {
		hostname = new URL(value).hostname;
	} catch {
		return undefined;
	}
	return Object.hasOwn(REGISTRY_BY_HOSTNAME, hostname)
		? REGISTRY_BY_HOSTNAME[hostname]
		: undefined;
}

describe("constants.ts entity links agree with llms.txt", () => {
	const llmsTxt = readFileSync(resolve(SITE_ROOT, "app/llms.txt/route.ts"), "utf8");

	// Package pages llms.txt advertises, normalised to the public package page
	// that sameAs uses (llms.txt links registry.npmjs.org because the www host
	// bot-challenges non-browser clients; sameAs is for identity, not fetching).
	const advertised = [
		...[...llmsTxt.matchAll(/https:\/\/registry\.npmjs\.org\/([@\w./-]+)/g)].map(
			(m) => `https://www.npmjs.com/package/${m[1]}`,
		),
		...[...llmsTxt.matchAll(/https:\/\/pypi\.org\/project\/[\w-]+\//g)].map((m) => m[0]),
	];

	it("llms.txt advertises at least one npm and one PyPI package", () => {
		const registries = advertised.map(registryOf);
		expect(registries).toContain("npm");
		expect(registries).toContain("pypi");
	});

	it("does not treat look-alike hosts as registry links", () => {
		expect(registryOf("https://npmjs.com.evil.example/package/x")).toBeUndefined();
		expect(
			registryOf("https://evil.example/?u=https://pypi.org/project/x"),
		).toBeUndefined();
		expect(registryOf("npmjs.com/package/x")).toBeUndefined();
		expect(registryOf("https://www.npmjs.com/package/x")).toBe("npm");
		expect(registryOf("https://pypi.org/project/x/")).toBe("pypi");
	});

	it("SAME_AS links every package llms.txt advertises", () => {
		const missing = advertised.filter(
			(u) => !(SAME_AS as readonly string[]).includes(u),
		);
		expect(missing).toEqual([]);
	});
});
