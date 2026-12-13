import { source } from "@/lib/source";
import { techArticleNode } from "@/components/structured-data";
import {
	docsArticleNode,
	isCanonicalDocsPage,
	SCHEMA_FEED_HEADERS,
	STANDALONE_DOCS_ARTICLES,
	toJsonLines,
} from "@/lib/schema-feeds";

// Schema Feed: one TechArticle per docs page as schema.org JSON Lines. MDX pages
// go through docsArticleNode(), the builder each of them renders its JSON-LD
// with; non-canonical copies are skipped. The standalone docs routes add their
// STANDALONE_DOCS_ARTICLES entries, the values those pages render. Listed in
// /schema-map.xml.
export const revalidate = false;

export function GET(): Response {
	const mdx = source
		.getPages()
		.filter((page) => isCanonicalDocsPage(page.slugs))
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
	const standalone = Object.values(STANDALONE_DOCS_ARTICLES).map((a) =>
		techArticleNode(a),
	);
	const nodes = [...mdx, ...standalone].sort((a, b) =>
		String(a.url).localeCompare(String(b.url)),
	);
	return new Response(toJsonLines(nodes), { headers: SCHEMA_FEED_HEADERS });
}
