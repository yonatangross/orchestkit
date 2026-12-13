import {
	SCHEMA_FEED_HEADERS,
	siteEntityNodes,
	toJsonLines,
} from "@/lib/schema-feeds";

// Schema Feed: the site's entity nodes (Organization, Person, WebSite,
// SoftwareApplication, Service, FAQPage) as schema.org JSON Lines. Listed in
// /schema-map.xml. Built by lib/schema-feeds.ts from the homepage builders.
export const revalidate = false;

export function GET(): Response {
	return new Response(toJsonLines(siteEntityNodes()), {
		headers: SCHEMA_FEED_HEADERS,
	});
}
