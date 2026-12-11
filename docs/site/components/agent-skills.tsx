import { AGENTS } from "@/lib/generated/agents-data";

// The skills each named agent preloads, read from agents-data.ts, which
// scripts/generate-docs-data.js builds from src/agents/*.md frontmatter, so the
// list holds by construction. An unknown agent id fails the page build.
export function AgentSkills({ ids }: { ids: string[] }) {
	return (
		<ul>
			{ids.map((id) => {
				const agent = AGENTS.find((a) => a.id === id);
				if (!agent) throw new Error(`AgentSkills: no agent named ${id}`);
				return (
					<li key={id}>
						<code>{id}</code>:{" "}
						{agent.skills.length ? agent.skills.join(", ") : "no preloaded skills"}
					</li>
				);
			})}
		</ul>
	);
}
