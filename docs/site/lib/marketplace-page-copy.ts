// Copy for /claude-code-plugins-marketplace, kept out of page.tsx because a Next
// page file may export only route fields. Every statement about how Claude Code
// behaves cites an Anthropic page from SOURCES; every statement about what this
// marketplace lists is read from .claude-plugin/marketplace.json. No install
// counts, ratings or ranking claims: none were measured. Layout approved by the
// operator on 2026-12-09, saved at approved-design/marketplace-page-mockup.txt.
import { SITE } from "@/lib/constants";
import { type SourceId, readMarketplace } from "@/lib/marketplace";

export const MARKETPLACE = readMarketplace();
export const MODS = MARKETPLACE.plugins.filter((p) => p.kind === "mod");
const ORK = MARKETPLACE.plugins.find((p) => p.name === "ork");
export const STABLE_TAG = ORK?.ref ?? "";
export const REPO = "yonatangross/orchestkit";
export const PATH = "/claude-code-plugins-marketplace";
export const TITLE = "Add the OrchestKit plugin marketplace to Claude Code";
export const SEO_TITLE = "Claude Code plugins marketplace: add OrchestKit";
export const ALPHA_ANCHOR =
	"/docs/getting-started/installation#prerelease-channel-claude-code";
export const MODS_PAGE = "/docs/getting-started/claude-code/mods";

const editions = MARKETPLACE.plugins.filter((p) => p.kind === "plugin").map((p) => p.name);
const inventory = `${editions.join(", ")} and ${MODS.length} mods`;

export const DESCRIPTION = `Add the OrchestKit plugin marketplace to Claude Code with one command. Explore ${inventory} and see how each plugin is pinned or updated.`;

// The answer block: under 60 words, no "it depends".
export const MARKETPLACE_ANSWER = `${SITE.name} runs its own Claude Code plugin marketplace from the GitHub repository ${REPO}. Add it with one command, then install ork@${MARKETPLACE.name}. It lists ${inventory}. Anthropic's official marketplace is a separate catalog that Claude Code adds by itself.`;

// The mods version rule, one sentence shared by the section and the FAQ (by
// construction, one string).
export const MODS_VERSION_RULE =
	"Mods are on by default in Claude Code 2.1.287 or later. On 2.1.266 to 2.1.286 set CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1. Older builds install them and they do nothing.";

export const MARKETPLACE_FAQS: ReadonlyArray<{
	question: string;
	answer: string;
	cites: readonly SourceId[];
}> = [
	{
		question: "What is a Claude Code plugin marketplace?",
		answer:
			"A plugin marketplace is a catalog that lists plugins and says where to fetch each one. It is a .claude-plugin/marketplace.json file with a name, an owner and a plugins array. You add the marketplace to Claude Code once, then install plugins from it by name.",
		cites: ["A1"],
	},
	{
		question: "How do I install a plugin from a marketplace?",
		answer: `Add the marketplace first, then install with the plugin name, an at sign and the marketplace name, for example ork@${MARKETPLACE.name}. In a session use /plugin install. From a shell use claude plugin install. Naming the marketplace makes Claude Code refresh it before the lookup.`,
		cites: ["A2", "A6"],
	},
	{
		question: "Can I pin a version of this marketplace?",
		answer: `Yes. Add #ref to the repository to pin a branch or tag, for example ${REPO}#${STABLE_TAG}. A marketplace added with a ref updates to the latest commit of that ref. Inside a marketplace, each plugin entry can also carry its own ref or a full commit sha.`,
		cites: ["A3", "A6", "A7"],
	},
	{
		question: "What is ork-alpha and should I install it?",
		answer:
			"ork-alpha is a second plugin in this marketplace that tracks main, so it carries alpha and beta builds ahead of the stable ork plugin. Install it only if you want unreleased changes. The install page has its commands.",
		cites: [],
	},
	{
		question: "Do the mods work in Cursor or Codex?",
		answer: `No. Mods run only in Claude Code, and installing ork does not install them. ${MODS_VERSION_RULE}`,
		cites: [],
	},
	{
		question: "How do I make my own marketplace?",
		answer:
			"Create a .claude-plugin/marketplace.json with a name, an owner and a plugins array, where each plugin needs a name and a source. Run claude plugin validate ./my-marketplace after every edit, then add it with /plugin marketplace add. Anthropic's guide covers the details.",
		cites: ["A1"],
	},
];
