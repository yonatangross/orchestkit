import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage } from "@/components/content-page";
import {
	StructuredData,
	breadcrumbNode,
	faqPageNode,
	organizationNode,
	personNode,
	techArticleNode,
} from "@/components/structured-data";
import { COUNTS, SITE } from "@/lib/constants";
import { PLUGIN_BLURBS, SOURCES, type SourceId } from "@/lib/marketplace";
import {
	ALPHA_ANCHOR,
	DESCRIPTION,
	MARKETPLACE,
	MARKETPLACE_ANSWER,
	MARKETPLACE_FAQS,
	MODS_PAGE,
	MODS_VERSION_RULE,
	PATH,
	REPO,
	SEO_TITLE,
	STABLE_TAG,
	TITLE,
} from "@/lib/marketplace-page-copy";

export const metadata: Metadata = {
	title: SEO_TITLE,
	description: DESCRIPTION,
	alternates: { canonical: `${SITE.domain}${PATH}` },
};

function Cite({ id }: { id: SourceId }) {
	const s = SOURCES[id];
	return (
		<sup>
			<a
				href={s.url}
				target="_blank"
				rel="noopener noreferrer"
				aria-label={`Source: ${s.label}`}
			>
				[{id}]
			</a>
		</sup>
	);
}

function kindLabel(kind: "plugin" | "mod") {
	return kind === "mod" ? "Mod" : "Plugin";
}

export default function MarketplacePage() {
	return (
		<ContentPage title={TITLE} path={PATH} lead={MARKETPLACE_ANSWER}>
			<StructuredData
				nodes={[
					organizationNode(),
					personNode(),
					techArticleNode({
						headline: TITLE,
						description: DESCRIPTION,
						path: PATH,
						datePublished: "2026-12-09",
						dateModified: "2026-12-09",
					}),
					faqPageNode(MARKETPLACE_FAQS),
					breadcrumbNode([
						{ name: SITE.name, url: SITE.domain },
						{ name: TITLE, url: `${SITE.domain}${PATH}` },
					]),
				]}
			/>

			<h2>How do I add this marketplace?</h2>
			<p>
				In a Claude Code session, add it and install the stable plugin:
			</p>
			<pre className="my-4 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-fd-muted p-4 text-sm">
				<code>{SITE.installSlashCommands.join("\n")}</code>
			</pre>
			<p>
				From a shell the same two steps are one line:
			</p>
			<pre className="my-4 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-fd-muted p-4 text-sm">
				<code>{SITE.installCommand}</code>
			</pre>
			<ul>
				<li>
					<strong>Pin a tag:</strong>{" "}
					<code>
						/plugin marketplace add {REPO}#{STABLE_TAG}
					</code>{" "}
					<Cite id="A7" />
				</li>
				<li>
					<strong>Refresh:</strong>{" "}
					<code>claude plugin marketplace update {MARKETPLACE.name}</code>{" "}
					<Cite id="A6" />
				</li>
				<li>
					<strong>Auto-update is off by default</strong> for third-party
					marketplaces, this one included. Turn it on under{" "}
					<code>/plugin</code> then Marketplaces. <Cite id="A4" />
				</li>
			</ul>

			<h2>What does this marketplace list?</h2>
			<p>
				Read from the repository&apos;s <code>marketplace.json</code> when the
				site is built. The <code>ork</code> plugin carries {COUNTS.skills}{" "}
				skills and {COUNTS.agents} agents. From 13.0.0 the {COUNTS.hooks} hooks
				are in the optional <code>ork-guards</code> plugin, for Claude Code only.
			</p>
			<table>
				<thead>
					<tr>
						<th>Entry</th>
						<th>Fetched from</th>
						<th>What it is</th>
					</tr>
				</thead>
				<tbody>
					{MARKETPLACE.plugins.map((p) => (
						<tr key={p.name}>
							<td>
								<code>{p.name}</code>
								<br />
								<span className="text-xs">{kindLabel(p.kind)}</span>
							</td>
							<td>
								<code>{p.ref}</code>
							</td>
							<td>
								{PLUGIN_BLURBS[p.name]}
								{p.name === "ork-alpha" ? (
									<>
										{" "}
										<Link href={ALPHA_ANCHOR}>Install commands</Link>.
									</>
								) : null}
							</td>
						</tr>
					))}
				</tbody>
			</table>
			<p>
				<strong>Mods</strong> run only in Claude Code. {MODS_VERSION_RULE}{" "}
				<Link href={MODS_PAGE}>The mods pages</Link> have each one&apos;s
				commands.
			</p>

			<h2>How is this different from the official marketplace?</h2>
			<table>
				<thead>
					<tr>
						<th />
						<th>
							<code>claude-plugins-official</code>
						</th>
						<th>
							<code>{MARKETPLACE.name}</code>
						</th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td>Run by</td>
						<td>
							Anthropic <Cite id="A5" />
						</td>
						<td>Yonyon, the studio behind {SITE.name}</td>
					</tr>
					<tr>
						<td>How you get it</td>
						<td>
							Claude Code adds it on your first interactive terminal session{" "}
							<Cite id="A5" />
						</td>
						<td>You add it with one command</td>
					</tr>
					<tr>
						<td>Auto-update by default</td>
						<td>
							On <Cite id="A4" />
						</td>
						<td>
							Off <Cite id="A4" />
						</td>
					</tr>
					<tr>
						<td>Community catalog</td>
						<td>
							<code>claude-community</code>, added by hand <Cite id="A5" />
						</td>
						<td>None</td>
					</tr>
				</tbody>
			</table>
			<p>
				For the wider field of marketplaces and directories, see{" "}
				<Link href="/best-claude-code-plugins">
					Best Claude Code plugins and marketplaces
				</Link>
				. We maintain {SITE.name}, so read that survey with the disclosure in
				mind.
			</p>

			<h2>Frequently asked questions</h2>
			{MARKETPLACE_FAQS.map((f) => (
				<div key={f.question}>
					<h3>{f.question}</h3>
					<p>
						{f.answer}
						{f.cites.map((id) => (
							<Cite key={id} id={id} />
						))}
					</p>
				</div>
			))}

			<h2>Sources</h2>
			<p>
				Claude Code behaviour is from Anthropic&apos;s documentation, read on 9
				December 2026. What this marketplace lists is read from{" "}
				<a
					href={`https://github.com/${REPO}/blob/main/.claude-plugin/marketplace.json`}
					target="_blank"
					rel="noopener noreferrer"
				>
					its marketplace.json
				</a>
				.
			</p>
			<ul>
				{(Object.keys(SOURCES) as SourceId[]).map((id) => (
					<li key={id}>
						[{id}]{" "}
						<a href={SOURCES[id].url} target="_blank" rel="noopener noreferrer">
							{SOURCES[id].label}
						</a>
					</li>
				))}
			</ul>
		</ContentPage>
	);
}
