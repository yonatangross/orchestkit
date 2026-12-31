// What the OrchestKit plugin marketplace lists, read from the repository's own
// .claude-plugin/marketplace.json at build time, so the page for
// /claude-code-plugins-marketplace never carries a typed copy of a plugin list,
// a version or a pin. Same repo-root read as scripts/lab-manifest.mjs
// (`--repo ../..`) and the sitemap's git dates: the build runs with the
// repository checked out, cwd is docs/site.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type MarketplacePlugin = {
	name: string;
	version: string | null;
	/** "plugin" for plugins/<name>, "mod" for mods/<name>. */
	kind: "plugin" | "mod";
	/** The git ref the entry is fetched from: a tag (stable) or a branch. */
	ref: string;
};

type RawEntry = {
	name: string;
	version?: string;
	source?: { source?: string; path?: string; ref?: string };
};

const MARKETPLACE_PATH = [".claude-plugin", "marketplace.json"];

/** The marketplace name (what follows the @ sign) and every entry it lists. */
export function readMarketplace(
	root: string = join(process.cwd(), "..", ".."),
): { name: string; plugins: MarketplacePlugin[] } {
	const raw = JSON.parse(readFileSync(join(root, ...MARKETPLACE_PATH), "utf8")) as {
		name: string;
		plugins: RawEntry[];
	};
	const plugins = raw.plugins.map((p): MarketplacePlugin => {
		const path = p.source?.path ?? "";
		return {
			name: p.name,
			version: p.version ?? null,
			kind: path.startsWith("mods/") ? "mod" : "plugin",
			ref: p.source?.ref ?? "",
		};
	});
	return { name: raw.name, plugins };
}

/** One plain line per plugin. Keyed by name so a new entry without a line fails
 * __tests__/marketplace-page.test.ts instead of shipping with a blank cell. */
export const PLUGIN_BLURBS: Readonly<Record<string, string>> = {
	ork: "The stable plugin: skills and agents, pinned to a release tag.",
	"ork-guards": "Optional guards for Claude Code: command checks and output masking.",
	// The 13.0.0 pin takes ork-lite off the list and renames it to ork.
	"ork-lite": "ork without hooks. The 13.0.0 release moves its users to ork.",
	"ork-alpha": "Prerelease channel. It tracks main, ahead of the stable plugin.",
	"secrets-veil": "Masks secret values in tool results before the model reads them.",
	"memory-lens": "Recalls the few memories related to each prompt you send.",
	"prompt-enhancer": "Beta: rewrites your draft prompt into a short, stack-aware one.",
};

/** Anthropic documentation each fact on the page rests on. */
export const SOURCES = {
	A1: {
		label: "Create a marketplace",
		url: "https://code.claude.com/docs/en/plugin-marketplaces",
	},
	A2: {
		label: "Troubleshoot plugins: install with an explicit marketplace",
		url: "https://code.claude.com/docs/en/plugins/troubleshooting",
	},
	A3: {
		label: "Plugin marketplaces reference: ref and sha",
		url: "https://code.claude.com/docs/en/plugins/marketplace-reference",
	},
	A4: {
		label: "Plugin loading: when auto-update runs",
		url: "https://code.claude.com/docs/en/plugins/loading",
	},
	A5: {
		label: "Anthropic's marketplaces",
		url: "https://code.claude.com/docs/en/plugins/anthropic-marketplaces",
	},
	A6: {
		label: "Plugin CLI reference",
		url: "https://code.claude.com/docs/en/plugins/cli-reference",
	},
	A7: {
		label: "Install and manage plugins",
		url: "https://code.claude.com/docs/en/plugins/install",
	},
} as const;

export type SourceId = keyof typeof SOURCES;
