import Link from "next/link";
import { AnalyticsChoiceControl } from "@/components/analytics-choice-control";
import { SITE, YONYON } from "@/lib/constants";

/**
 * Site footer for every home-layout route (home, changelog, community, compare,
 * pricing, ...) and the 404. It used to live inside the home page only, so
 * changelog, community and the 404 ended with no footer (visual audit
 * 2026-09-25).
 */
export function SiteFooter() {
  return (
    <footer>
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-x-8 gap-y-3 px-7 py-5 text-[13px] text-fd-muted-foreground">
        <span className="group inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
          {/* inline copy of yonatan-hq/portfolio public/favicon.svg, may drift, nothing checks it */}
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 120 120"
            width="18"
            height="18"
            className="shrink-0 transition-transform duration-150 group-has-[a:hover]:-translate-y-px motion-reduce:transition-none motion-reduce:group-has-[a:hover]:translate-y-0"
          >
            <rect width="120" height="120" rx="27" fill="#2b222b" />
            <path
              d="M33.74 99.23V88.14H41.35Q44.26 88.14 45.66 87.25Q47.06 86.35 47.85 84.22L49.53 80.08H45.38L23.99 22.62H38.89L53.9 66.64L68.23 22.62H83.13L59.72 88.7Q57.7 94.3 54.06 96.77Q50.42 99.23 43.93 99.23Z"
              fill="#fbf6f9"
            />
            <rect
              x="78"
              y="22"
              width="24"
              height="24"
              rx="5"
              fill="#c8962f"
              className="transition-[filter] duration-150 group-has-[a:hover]:brightness-125 motion-reduce:transition-none"
            />
          </svg>
          <span>
            OrchestKit is built by{" "}
            <a
              href={YONYON.apex}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-fd-border underline-offset-4 hover:text-fd-primary"
            >
              {YONYON.name}
            </a>
            {" · "}
          Built with{" "}
          <a
            href="https://fumadocs.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-fd-border underline-offset-4 hover:text-fd-primary"
          >
            Fumadocs
          </a>
          </span>
        </span>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
          <a href={SITE.github} target="_blank" rel="noopener noreferrer" className="hover:text-fd-foreground">
            GitHub
          </a>
          <a href={SITE.githubOrg} target="_blank" rel="noopener noreferrer" className="hover:text-fd-foreground">
            GitHub org
          </a>
          <Link href="/docs/getting-started/installation" className="hover:text-fd-foreground">
            Docs
          </Link>
          <Link href="/changelog" className="hover:text-fd-foreground">
            Changelog
          </Link>
          <Link href="/community" className="hover:text-fd-foreground">
            Community
          </Link>
          <Link href="/factory-ride" className="hover:text-fd-foreground">
            Factory ride
          </Link>
          <Link href="/developers" className="hover:text-fd-foreground">
            Developers
          </Link>
          <Link href="/compare" className="hover:text-fd-foreground">
            Compare
          </Link>
          <Link href="/pricing" className="hover:text-fd-foreground">
            Pricing
          </Link>
          <Link href="/about" className="hover:text-fd-foreground">
            About
          </Link>
          <a href={YONYON.contact} target="_blank" rel="noopener noreferrer" className="hover:text-fd-foreground">
            Contact
          </a>
          <Link href="/privacy" className="hover:text-fd-foreground">
            Privacy
          </Link>
          <Link href="/terms" className="hover:text-fd-foreground">
            Terms
          </Link>
          <Link href="/accessibility" className="hover:text-fd-foreground">
            Accessibility
          </Link>
          <AnalyticsChoiceControl />
        </nav>
        {/*
          Directory listing badge, copied from aiagentsdirectory.com's own embed
          generator (the slug-less "featured" variant, used before the agent has a
          /agent/<slug> page). Keep `rel="noopener"` exactly: it carries no nofollow,
          and that dofollow link back is what the free listing requires.
        */}
        <div className="basis-full">
          <a
            href="https://aiagentsdirectory.com"
            target="_blank"
            rel="noopener"
            title="Discover AI Agents Directory"
            className="inline-block opacity-80 transition-opacity hover:opacity-100 motion-reduce:transition-none"
          >
            {/* biome-ignore lint/performance/noImgElement: third-party SVG badge served from the directory, fixed size, next/image adds nothing */}
            <img
              src="https://aiagentsdirectory.com/featured-badge.svg?v=2024"
              alt="Featured on AI Agents Directory"
              width="200"
              height="50"
              loading="lazy"
              decoding="async"
              className="h-8 w-auto"
            />
          </a>
        </div>
      </div>
    </footer>
  );
}
