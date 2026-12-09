import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage } from "@/components/content-page";
import { COUNTS, SITE } from "@/lib/constants";
import { SKILLS } from "@/lib/generated/skills-data";
import {
	StructuredData,
	organizationNode,
	personNode,
	techArticleNode,
	breadcrumbNode,
} from "@/components/structured-data";

const COMMANDS = Object.values(SKILLS)
	.filter((skill) => skill.userInvocable)
	.sort((a, b) => a.name.localeCompare(b.name));

export const metadata: Metadata = {
	title: `OrchestKit slash commands: ${COUNTS.commands} skills you call by name`,
	description: `The ${COUNTS.commands} user-invocable OrchestKit skills. Each one runs as /ork:<name> in Claude Code.`,
	alternates: { canonical: `${SITE.domain}/docs/commands` },
};

export default function DocsCommandsPage() {
	return (
		<ContentPage
			title="OrchestKit slash commands"
			path="/docs/commands"
			lead={`${COUNTS.commands} of the ${COUNTS.skills} skills are user-invocable. In Claude Code each one runs as /ork:<name>. The other skills load by themselves when an agent needs them.`}
		>
			<StructuredData
				nodes={[
					organizationNode(),
					personNode(),
					techArticleNode({
						headline: "OrchestKit slash commands",
						description: `The ${COUNTS.commands} user-invocable OrchestKit skills.`,
						path: "/docs/commands",
						datePublished: "2026-12-09",
					}),
					breadcrumbNode([
						{ name: "OrchestKit", url: SITE.domain },
						{ name: "Slash commands", url: `${SITE.domain}/docs/commands` },
					]),
				]}
			/>
			<p>
				The list comes from the same data as the{" "}
				<Link href="/docs/reference/skills">skills reference</Link>, so a
				new command shows here after the next site build.
			</p>
			<ul>
				{COMMANDS.map((skill) => (
					<li key={skill.name}>
						<Link href={`/docs/reference/skills/${skill.name}`}>
							<code>/ork:{skill.name}</code>
						</Link>
						{": "}
						{skill.description}
					</li>
				))}
			</ul>
		</ContentPage>
	);
}
