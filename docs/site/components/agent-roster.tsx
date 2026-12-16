import { AGENTS } from "@/lib/generated/shared-data";

// The agent roster on agents/overview, rendered from src/agents frontmatter (via
// scripts/generate-docs-data.js) instead of a hand-kept table. The hand table drifted:
// it listed 10 rows under a heading that said 11, and two model tiers were wrong.
// The groups are editorial; every raw metadata.category must map to one, or the build
// of this page throws rather than silently dropping an agent.
const GROUPS: { title: string; categories: string[] }[] = [
	{ title: "Frontend & Design", categories: ["frontend", "design"] },
	{ title: "Testing & QA", categories: ["testing"] },
	{ title: "DevOps & Release", categories: ["devops", "git"] },
	{ title: "Backend & Data", categories: ["backend", "data"] },
	{ title: "Security", categories: ["security"] },
	{ title: "LLM & AI", categories: ["llm"] },
	{ title: "Product & Research", categories: ["product", "research"] },
];

export function AgentRoster() {
	const known = new Set(GROUPS.flatMap((g) => g.categories));
	const orphan = AGENTS.find((a) => !known.has(a.category));
	if (orphan) {
		throw new Error(
			`AgentRoster: agent ${orphan.name} has category "${orphan.category}", which no group lists`,
		);
	}
	return (
		<>
			{GROUPS.map((g) => {
				const rows = AGENTS.filter((a) => g.categories.includes(a.category));
				return (
					<section key={g.title}>
						<h3>
							{g.title} ({rows.length})
						</h3>
						<table>
							<thead>
								<tr>
									<th scope="col">Agent</th>
									<th scope="col">Model</th>
									<th scope="col">Purpose</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((a) => (
									<tr key={a.name}>
										<td>
											<code>{a.name}</code>
										</td>
										<td>{a.model}</td>
										<td>{a.description}</td>
									</tr>
								))}
							</tbody>
						</table>
					</section>
				);
			})}
		</>
	);
}
