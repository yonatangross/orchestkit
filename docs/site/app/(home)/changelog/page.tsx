import type { Metadata } from "next";
import { ChangelogRail } from "@/components/changelog-rail";
import { ReleaseTimelineStrip } from "@/components/changelog-timeline-strip";
import {
  ChangelogLegend,
  ImpactLegend,
  RecentVersions,
} from "@/components/changelog-legend";
import { ChronoBoard } from "@/components/ui/chrono-board";
import { CHANGELOG_ENTRIES } from "@/lib/generated/changelog-data";
import { buildVersionChronoCards } from "@/lib/chrono-board-release";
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
  const latest = CHANGELOG_ENTRIES[0];

  return (
    <main className="changelog-veil mx-auto w-full max-w-[960px] px-7 py-16 sm:py-20">
      <p className="font-mono text-[11.5px] font-medium uppercase tracking-[0.06em] text-fd-muted-foreground">
        {CHANGELOG_ENTRIES.length} releases
        {latest ? ` · latest ${latest.version}` : ""}
      </p>
      <h1
        data-speakable-headline
        className="mt-3 text-3xl font-semibold tracking-tight text-fd-foreground sm:text-4xl"
      >
        Changelog
      </h1>
      <p
        data-speakable-summary
        className="mt-4 max-w-[640px] text-base leading-7 text-fd-muted-foreground"
      >
        Every {SITE.name} release, newest first. Each release says what changed for you
        and what to do, written from the pull requests, grouped by impact. Follows{" "}
        <a
          href="https://keepachangelog.com/"
          className="text-fd-primary underline underline-offset-2"
        >
          Keep a Changelog
        </a>{" "}
        and{" "}
        <a
          href="https://semver.org/"
          className="text-fd-primary underline underline-offset-2"
        >
          Semantic Versioning
        </a>
        . Subscribe via{" "}
        <a href="/rss.xml" className="text-fd-primary underline underline-offset-2">
          RSS
        </a>
        .
      </p>

      <div className="mt-8 space-y-4">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-fd-muted-foreground">
          How to read a release
        </p>
        {/* A plain key. The same five types used to be drawn again below it as
            a boxes-and-lines diagram, which read as a sequence (QA 2026-09-25). */}
        <ImpactLegend />
        <ChangelogLegend />
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-fd-muted-foreground">
          Release timeline
        </p>
        <ReleaseTimelineStrip entries={CHANGELOG_ENTRIES.slice(0, 3)} />
        <h2
          id="release-activity-heading"
          className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-fd-muted-foreground"
        >
          Release activity
        </h2>
        <ChronoBoard
          cards={buildVersionChronoCards(CHANGELOG_ENTRIES, 5)}
          labelledBy="release-activity-heading"
        />
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-fd-muted-foreground">
          Recent versions
        </p>
        {/* One row of version cards. An arrow-chain diagram used to repeat the
            same six versions above it (QA 2026-09-25, NEW-3). */}
        <RecentVersions entries={CHANGELOG_ENTRIES.slice(0, 6)} />
      </div>

      <div className="mt-12">
        <ChangelogRail />
      </div>
    </main>
  );
}
