import { source } from "@/lib/source";
import {
	docsArticleNode,
	SCHEMA_FEED_HEADERS,
	toJsonLines,
} from "@/lib/schema-feeds";

// Schema Feed: one TechArticle per docs page as schema.org JSON Lines, built
// by docsArticleNode(), the builder each docs page renders its JSON-LD with.
// Listed in /schema-map.xml.
export const revalidate = false;

export function GET(): Response {
	const nodes = source
		.getPages()
		.slice()
		.sort((a, b) => a.url.localeCompare(b.url))
		.map((page) =>
			docsArticleNode({
				title: page.data.title,
				description: page.data.description,
				slugs: page.slugs,
				lastModified:
					page.data.lastModified instanceof Date
						? page.data.lastModified
						: undefined,
			}),
		);
	return new Response(toJsonLines(nodes), { headers: SCHEMA_FEED_HEADERS });
}
