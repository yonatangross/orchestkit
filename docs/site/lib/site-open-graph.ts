import type { Metadata } from "next";
import { SITE, SITE_TITLE } from "./constants";

// Base openGraph fields every marketing page must repeat. Next.js shallow-merges
// openGraph: a child object that only sets `url` drops layout siteName, type,
// and the file-based card image (see app/(home)/page.tsx and layout.tsx).
export const SITE_OPEN_GRAPH_IMAGE = {
	url: "/opengraph-image",
	width: 1200,
	height: 630,
	alt: SITE_TITLE,
} as const;

export function siteOpenGraph(
	url: string,
	extra?: Partial<NonNullable<Metadata["openGraph"]>>,
): NonNullable<Metadata["openGraph"]> {
	return {
		siteName: SITE.name,
		type: "website",
		images: [SITE_OPEN_GRAPH_IMAGE],
		url,
		...extra,
	};
}