import { createMDX } from "fumadocs-mdx/next";
import { withSourceMapUpload } from "./lib/posthog-sourcemaps.mjs";
import { siteHeaders, siteRewrites } from "./lib/site-http-rules.mjs";
import { siteRedirects } from "./lib/site-redirects.mjs";
import { singlePageSkillSlugs } from "./lib/skill-page-slugs.mjs";

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
	// `x-powered-by: Next.js` on every response names the framework to anyone
	// scanning and buys nothing back: no browser, agent or crawler reads it.
	// Measured on production 2026-09-14, every response carried it.
	poweredByHeader: false,
	// Build-time flag passthrough so the client bundle can gate the optional
	// Jev re-ranks without a server round-trip to discover them. Both values are
	// boolean flags, never secrets; TYPESAFE_API_KEY stays server-side.
	// ORK_SITE_JEV_SUGGEST gates the search typeahead, ORK_SITE_JEV_RERANK gates
	// related-pages; they are separate because the typeahead calls per keystroke
	// pause and related-pages calls per page render.
	env: {
		ORK_SITE_JEV_RERANK: process.env.ORK_SITE_JEV_RERANK ?? "",
		ORK_SITE_JEV_SUGGEST: process.env.ORK_SITE_JEV_SUGGEST ?? "",
	},
	images: {
		formats: ["image/avif", "image/webp"],
		remotePatterns: [
			{ protocol: "https", hostname: "cdn.sanity.io", pathname: "/images/**" },
		],
	},
	// Ship the raw .mdx sources so the Markdown-for-Agents route (app/api/md) can
	// read them at runtime on Vercel (they would otherwise be traced only as the
	// compiled MDX components, not as raw files).
	outputFileTracingIncludes: {
		"/api/md/[[...slug]]": ["./content/docs/**/*.mdx"],
		// /llms-full.txt concatenates every doc body at request time.
		"/llms-full.txt": ["./content/docs/**/*.mdx"],
	},
	// Map agent-discovery well-known paths to their route handlers. Done via
	// rewrites (rather than dot-folders under app/) so the URLs are stable and
	// independent of Next's file-router handling of "." segments.
	// PostHog's ingestion API is sensitive to a trailing-slash redirect on its
	// paths, so Next must not add one.
	skipTrailingSlashRedirect: true,
	rewrites: async () => siteRewrites(),
	redirects: async () => siteRedirects(singlePageSkillSlugs()),
	headers: async () => siteHeaders(),
};

const site = withMDX(config);

// Uploads source maps to PostHog at build time, then deletes them so the site
// keeps serving none. Loaded only when a personal API key is set, so preview,
// local and CI builds skip the wrapper and its CLI entirely. It stays the
// outermost wrapper: PostHog's build hooks are dropped otherwise.
export default await withSourceMapUpload(site, process.env);
