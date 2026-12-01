"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/lib/copy-text";
import { track } from "@/lib/search-beacon";
import { Mark } from "./agent-icon";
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

function useCopyState(text: string, item: "page" | "mcp") {
	const [state, setState] = useState<"idle" | "copied" | "blocked">("idle");
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);
	const copy = () => {
		track("agent_view_copied", { site: "orchestkit", item });
		void copyText(text).then((ok) => {
			setState(ok ? "copied" : "blocked");
			if (timer.current) clearTimeout(timer.current);
			timer.current = setTimeout(() => setState("idle"), 2000);
		});
	};
	return { state, copy };
}

function CopyLabel({ state, idle }: { state: "idle" | "copied" | "blocked"; idle: string }) {
	return (
		<>
			{state === "copied" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
			<span aria-live="polite">
				{state === "copied" ? "Copied" : state === "blocked" ? "Copy was blocked" : idle}
			</span>
		</>
	);
}

/**
 * The agents view: the page as a short Markdown document, and the docs MCP
 * command. No card widget here (approved design, round 2, 2026-12-01).
 */
export function AgentsView({
	markdown,
	mcpCommand,
	mcpToolCount,
}: {
	markdown: string;
	mcpCommand: string;
	mcpToolCount: number;
}) {
	const [open, setOpen] = useState(false);
	const page = useCopyState(markdown, "page");
	const mcp = useCopyState(mcpCommand, "mcp");
	const size = (new TextEncoder().encode(markdown).length / 1024).toFixed(1);

	return (
		<section className="ork-agents" aria-labelledby="agents-view-heading">
			<h2 id="agents-view-heading" className="sr-only">
				This page for agents, in Markdown
			</h2>
			<div className="ork-agents-grid">
				<div className={`ork-doc${open ? " ork-doc-open" : ""}`}>
					<div className="ork-doc-head">
						<Mark name="markdown" size={20} />
						<span className="ork-doc-name">page.md</span>
						<span className="ork-doc-size">· {size} KB</span>
						<button type="button" className="ork-doc-copy" onClick={page.copy}>
							<CopyLabel state={page.state} idle="Copy page" />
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
						<CopyLabel state={mcp.state} idle="Copy" />
					</button>
				</aside>
			</div>
		</section>
	);
}
