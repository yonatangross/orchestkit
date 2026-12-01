"use client";

import { useEffect, useRef, useState } from "react";
import { TAKE_AGENTS } from "@/lib/agent-take";
import { buildAgentsViewMarkdown } from "@/lib/agents-view";
import { copyText } from "@/lib/copy-text";
import { track } from "@/lib/search-beacon";
import { HarnessMark, Mark } from "./agent-icon";
import { HarnessPicker, useSyncedHarness } from "./harness-picker";
import "./audience.css";

type LineKind = "heading" | "code" | "url" | "text";

/** One row per Markdown line, so headings, code and URLs can be coloured. */
function markdownLines(markdown: string): { text: string; kind: LineKind }[] {
	let fence = false;
	return markdown.split("\n").map((text) => {
		const edge = text.startsWith("```");
		const kind: LineKind =
			fence || edge ? "code" : text.startsWith("#") ? "heading" : /^\s+https?:/.test(text) ? "url" : "text";
		if (edge) fence = !fence;
		return { text, kind };
	});
}

type CopyState = "idle" | "copied" | "blocked";

function useCopyState(text: string, event: Record<string, string>) {
	// The result belongs to the text it copied: another harness starts idle.
	const [result, setResult] = useState<{ text: string; state: CopyState } | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);
	const copy = () => {
		track("agent_view_copied", { site: "orchestkit", ...event });
		void copyText(text).then((ok) => {
			setResult({ text, state: ok ? "copied" : "blocked" });
			if (timer.current) clearTimeout(timer.current);
			timer.current = setTimeout(() => setResult(null), 2000);
		});
	};
	const state: CopyState = result?.text === text ? result.state : "idle";
	return { state, copy };
}

function CopyLabel({ state, idle }: { state: CopyState; idle: string }) {
	return (
		<span aria-live="polite">
			{state === "copied" ? "Copied" : state === "blocked" ? "Copy was blocked" : idle}
		</span>
	);
}

/**
 * The agents view: the harness picker, the page as a short Markdown document
 * for that harness, and the docs MCP command. No card widget here (approved
 * design, round 2, 2026-12-01; picker added by round 3, option B).
 */
export function AgentsView({ mcpCommand, mcpToolCount }: { mcpCommand: string; mcpToolCount: number }) {
	const [open, setOpen] = useState(false);
	const { id: picked } = useSyncedHarness();
	const agent = TAKE_AGENTS.find((item) => item.id === picked) ?? TAKE_AGENTS[0];
	const markdown = buildAgentsViewMarkdown(agent.id);
	const page = useCopyState(markdown, { item: "page", agent: agent.id });
	const mcp = useCopyState(mcpCommand, { item: "mcp" });
	const size = (new TextEncoder().encode(markdown).length / 1024).toFixed(1);

	return (
		<section className="ork-agents" aria-labelledby="agents-view-heading">
			<h2 id="agents-view-heading" className="sr-only">
				This page for agents, in Markdown
			</h2>
			<HarnessPicker name="ork-harness-agents" />
			<div className="ork-agents-grid">
				<div className={`ork-doc${open ? " ork-doc-open" : ""}`}>
					<div className="ork-doc-head">
						<Mark name="markdown" size={20} />
						<span className="ork-doc-name">page.md</span>
						<span className="ork-doc-size">· {size} KB</span>
						<button type="button" className="ork-doc-copy" onClick={page.copy}>
							<HarnessMark host={agent.id} size={20} />
							<CopyLabel state={page.state} idle={`Copy page · ${agent.name}`} />
						</button>
					</div>
					<div id="agents-view-markdown" className="ork-doc-body" data-grid-quiet>
						{markdownLines(markdown).map((line, index) => (
							// Lines repeat (blank lines, fences) and never reorder.
							<div key={index} data-kind={line.kind}>
								{line.text}
							</div>
						))}
					</div>
					<button
						type="button"
						className="ork-doc-more"
						aria-expanded={open}
						aria-controls="agents-view-markdown"
						onClick={() => setOpen((value) => !value)}
					>
						{open ? "Show less" : "Show all"}
					</button>
				</div>
				<aside className="ork-mcp" aria-label="MCP server">
					<h3>
						<Mark name="modelcontextprotocol" size={20} />
						<span>MCP</span>
						<small>{mcpToolCount} tools</small>
					</h3>
					<code>{mcpCommand}</code>
					<button type="button" className="ork-mcp-copy" onClick={mcp.copy} aria-label={mcp.state === "idle" ? "Copy the MCP command" : undefined}>
						{/* A Claude Code command, so it carries that logo under every pick. */}
						<HarnessMark host="claude" size={16} />
						<CopyLabel state={mcp.state} idle="Copy" />
					</button>
				</aside>
			</div>
		</section>
	);
}
