import { SITE } from "@/lib/constants";
import { SCHEMA_FEEDS } from "@/lib/schema-feeds";

// Schema Map for NLWeb Schema Feeds (SCHEMA_SPEC.md v0.1, section 4,
// github.com/nlweb-ai/website): sitemap format, one <url> per feed with a
// required sf:contentType. Named by the `schemamap:` directive in robots.txt.
// The feed list lives in lib/schema-feeds.ts.
export const revalidate = false;

function xmlEscape(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export function GET() {
	const items = SCHEMA_FEEDS.map(
		(f) =>
			`  <url>\n    <loc>${xmlEscape(`${SITE.domain}${f.path}`)}</loc>\n    <sf:contentType>${f.contentType}</sf:contentType>\n  </url>`,
	).join("\n");

	const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:sf="http://schema.org/schemas/schemafeed/0.1">\n${items}\n</urlset>\n`;

	return new Response(xml, {
		headers: {
			"Content-Type": "application/xml; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
		},
	});
}
