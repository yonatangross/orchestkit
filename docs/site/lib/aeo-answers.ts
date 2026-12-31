// Answer-first openers for the pages that match the AEO probe questions
// (15.11.2026, KB 01a1de35). An answer engine lifts the first lines of a page,
// so each opener answers the question in under 60 words, then the page gives
// the proof. Facts come from lib/host-support.ts: skills and agents load in
// Cursor and Codex too. No ranking claims.

import { COUNTS, SITE } from "@/lib/constants";

/** Top of /best-claude-code-plugins, before the disclosure and the lists. */
export const BEST_PLUGINS_ANSWER = `Short answer: start with Anthropic's official catalog, claude-plugins-official. For engineering depth, add a pack with its own tests. ${SITE.name}, which we maintain, is one such pack: ${COUNTS.skills} skills and ${COUNTS.agents} agents for Claude Code that also load in Cursor and Codex.`;

/**
 * First paragraph of content/docs/hooks/index.mdx, kept word for word in the
 * MDX (a test compares them).
 */
export const HOOKS_ANSWER =
	"OrchestKit ships no hooks. 13.0.0 removed the command guards and every other hook, and nothing replaces them. Use Claude Code's own permission rules and sandbox. The skills and agents still load in Claude Code, Cursor and Codex.";
