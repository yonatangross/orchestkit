import "./global.css";
import { Banner } from "fumadocs-ui/components/banner";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { AnalyticsConsentBanner } from "@/components/analytics-consent-banner";
import { SiteAnalytics } from "@/components/site-analytics";
import { BannerOffset } from "@/components/banner-offset";
import { ClientErrorReporter } from "@/components/client-error-reporter";
import { GitHubClickTracker } from "@/components/github-click-tracker";
import CustomSearchDialog from "@/components/search-dialog";
import { ThemeRevealOrigin } from "@/components/theme-reveal-origin";
import { WebMcpInlineScript } from "@/components/webmcp-inline-script";
import { WebMcpProvider } from "@/components/webmcp-provider";
import { WebVitalsReporter } from "@/components/web-vitals-reporter";
import { AUDIENCE_SCRIPT } from "@/lib/audience";
import { BANNER_TEXT, HOME_TITLE, PAGE_SUMMARY, SITE } from "@/lib/constants";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({
	subsets: ["latin"],
	variable: "--font-geist-mono",
});

export const metadata: Metadata = {
	title: {
		template: `%s | ${SITE.name}`,
		// Same as the homepage <title>, og:title and twitter:title (by construction, one constant HOME_TITLE).
		default: HOME_TITLE,
	},
	description: PAGE_SUMMARY.site,
	icons: {
		icon: [
			{ url: "/favicon.ico", sizes: "32x32" },
			{ url: "/favicon.svg", type: "image/svg+xml" },
		],
		apple: "/apple-touch-icon.png",
	},
	// Default canonical = site root. Per-page metadata overrides this with its own
	// `alternates.canonical` (docs pages and the trust/pricing pages already do).
	alternates: {
		canonical: SITE.domain,
		// rel="alternate" for the Markdown twin, the machine half of the
		// content negotiation middleware.ts already performs. An agent that can
		// read the HTML head now learns the Markdown URL without having to know
		// the "append .md" convention or to re-request with Accept: text/markdown.
		//
		// Scope matters more than coverage here. This default only reaches pages
		// that do NOT set their own `alternates`, because Next merges metadata
		// shallowly per top-level key. The 13 marketing pages under app/(home)
		// each set `alternates.canonical`, which replaces this object wholesale,
		// so none of them advertise a twin. That is deliberate: mdTarget() in
		// middleware.ts only maps "/" and "/docs/*", so a rel="alternate" on a
		// marketing page would point at a URL that answers with HTML, which is
		// worse for an agent than no link at all.
		types: {
			"text/markdown": `${SITE.domain}/index.md`,
			"application/rss+xml": `${SITE.domain}/rss.xml`,
		},
	},
	// Do not set openGraph/twitter title or description here. Next merges those
	// objects shallowly, so a fixed root title would override every child page
	// that only sets `title` (about, pricing, community, ...). Homepage social
	// copy is set on app/(home)/page.tsx; other pages inherit from their own
	// title + description.
	openGraph: {
		siteName: SITE.name,
		type: "website",
		url: SITE.domain,
	},
	twitter: {
		card: "summary_large_image",
	},
	metadataBase: new URL(SITE.domain),
};

// Dot-free: fumadocs hides a dismissed banner before hydration with the rule
// `.nd-banner-<key> #<id> { display: none }`, and a version id with dots
// ("#v10.0.0-beta.96") is an invalid selector the browser drops, so the
// banner flashed and left a stale offset for returning visitors (review,
// 2026-09-25). Dismissals keyed on the old dotted id reset once.
const BANNER_ID = `v${SITE.version.replace(/\./g, "-")}`;

export default function Layout({ children }: { children: ReactNode }) {
	return (
		<html
			lang="en"
			suppressHydrationWarning
			// First visit follows the visitor's system setting (RootProvider below,
			// operator pick 2026-11-29). "dark" here is the answer when that setting is
			// unknown: the theme script only runs with JS, so without it the page stays
			// dark. With JS, next-themes swaps this class before paint to the system
			// value, or to the theme the visitor picked with the switch (remembered in
			// localStorage, and it always wins).
			className={`dark ${geist.variable} ${geistMono.variable}`}
		>
			<body className="flex min-h-screen flex-col font-[family-name:var(--font-geist)]">
				<a
					href="#main-content"
					className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[9999] focus:rounded-md focus:bg-fd-primary focus:px-4 focus:py-2 focus:text-fd-primary-foreground focus:outline-none"
				>
					Skip to main content
				</a>
				{/* Home page only: picks the humans or agents view before paint
				    (lib/audience.ts). Here, not on the page, so a client-side
				    navigation never renders a script tag. Build-time constant. */}
				<script
					id="ork-audience"
					dangerouslySetInnerHTML={{ __html: AUDIENCE_SCRIPT }}
				/>
				{/* Own row, not sticky (operator, 2026-09-25). Fumadocs pins the banner
				    sticky top-0 while the nav also sticks at top 0, so after any scroll
				    the banner text showed through the nav (48px overlap). It now scrolls
				    away; BannerOffset feeds docs layouts its visible height, and the
				    side padding keeps the close X off the text on phones. */}
				<Banner
					id={BANNER_ID}
					className="relative ps-10 pe-10"
					changeLayout={false}
					// A named region, so the announcement sits in a landmark (axe
					// "region" fired on every route, QA 2026-09-25).
					role="region"
					aria-label="Release announcement"
				>
					{BANNER_TEXT}
				</Banner>
				<BannerOffset bannerId={BANNER_ID} />
				<RootProvider
					theme={{ defaultTheme: "system", enableSystem: true }}
					search={{ SearchDialog: CustomSearchDialog }}
				>
					<div id="main-content">{children}</div>
				</RootProvider>
				{/* Inline WebMCP registration, readable in the served HTML. After the
				    page content so a <form toolname> is parsed first; before the
				    provider, whose chunk path skips the names this one claims. */}
				<WebMcpInlineScript />
				<SiteAnalytics projectId="orchestkit" />
				<WebVitalsReporter />
				<ClientErrorReporter />
				<GitHubClickTracker />
				<ThemeRevealOrigin />
				<WebMcpProvider />
				{/* Before an answer PostHog only counts page views cookieless; Allow upgrades it. */}
				<AnalyticsConsentBanner />
			</body>
		</html>
	);
}
