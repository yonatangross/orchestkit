import type { Metadata } from "next";
import { ChangelogRail } from "@/components/changelog-rail";
import { releasePage } from "@/lib/changelog-archive";
import { SITE } from "@/lib/constants";
import { siteOpenGraph } from "@/lib/site-open-graph";

export const metadata: Metadata = {
  // Same copy as the seoTitle and description of the docs twin
  // (content/docs/changelog/index.mdx), which names this page as canonical.
  title: { absolute: `${SITE.name} Changelog: Every Claude Code Plugin Release` },
  description: `Every ${SITE.name} release, newest first, with what changed, why it matters and the PR to open. Follows Keep a Changelog and Semantic Versioning. RSS too.`,
  alternates: {
    canonical: `${SITE.domain}/changelog`,
    types: { "application/rss+xml": `${SITE.domain}/rss.xml` },
  },
  openGraph: siteOpenGraph(`${SITE.domain}/changelog`),
};

export default function ChangelogPage() {
  return (
    <main className="changelog-veil mx-auto w-full max-w-[880px] px-4 pt-9 pb-[60px] sm:px-6 sm:pt-14 sm:pb-20">
      <h1 data-speakable-headline className="mb-2.5 text-[34px] leading-[1.1] font-bold tracking-[-0.02em] sm:text-[40px]">
        Changelog
      </h1>
      <p data-speakable-summary className="mb-7 max-w-[56ch] leading-[1.6] text-fd-muted-foreground">
        What changed for you, newest first. Work inside the project is folded away.{" "}
        <a className="text-fd-primary-text underline" href="/rss.xml">RSS</a>
      </p>
      <ChangelogRail initial={releasePage()} />
    </main>
  );
}
