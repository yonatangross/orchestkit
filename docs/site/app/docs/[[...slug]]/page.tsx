import { source } from "@/lib/source";
import { findNeighbour } from "fumadocs-core/page-tree";
import {
  DocsPage,
  DocsBody,
  DocsDescription,
  DocsTitle,
  EditOnGitHub,
  PageLastUpdate,
} from "fumadocs-ui/page";
import { notFound } from "next/navigation";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { ContentH1 } from "@/components/content-h1";
import { SITE } from "@/lib/constants";
import { docsHtmlCanonical } from "@/lib/docs-canonical";
import { DOCS_PAGE_FAQS } from "@/lib/docs-page-faqs";
import { docsSearchDescription, docsSearchTitle } from "@/lib/search-copy";
import {
  breadcrumbNode,
  faqPageNode,
  organizationNode,
  personNode,
  techArticleNode,
} from "@/components/structured-data";
import { LazyContextualSkillSidebar } from "@/components/lazy/contextual-skill-sidebar";
import { LazySkillDependencyGraph } from "@/components/lazy/skill-dep-graph";
import { LazySkillRecommender } from "@/components/lazy/skill-recommender";
import { HostMark, HOST_PAGE_ICONS } from "@/components/host-marks";
import { GeorgeDivider } from "@/components/world/george";
import { SkillDossier } from "@/components/world/skill-dossier";
import { SkillFlow } from "@/components/world/skill-flow";
import { getSectionGlyph } from "@/components/world/station-glyphs";
import { DocsTable, HookEventTable } from "@/components/hook-event-table";
import { TrackedCodeBlock } from "@/components/tracked-code-block";
import { SKILLS } from "@/lib/generated/skills-data";
import { RelatedPages } from "@/components/related-pages";
import { getRelatedPages } from "@/lib/related-pages";
import { slugLabel } from "@/lib/slug-label";
import { TocPopoverRole } from "@/components/toc-popover-role";

/**
 * A skill reference page is /docs/reference/skills/<name> where <name>
 * exists in the generated skills dataset.
 */
function skillSlugOf(slugs: string[]): string | null {
  if (
    slugs.length === 3 &&
    slugs[0] === "reference" &&
    slugs[1] === "skills" &&
    slugs[2] in SKILLS
  ) {
    return slugs[2];
  }
  return null;
}

export default async function Page(props: {
  params: Promise<{ slug?: string[] }>;
}) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const MDX = page.data.body;
  const skillSlug = skillSlugOf(page.slugs);
  // Section identity row above the title: glyph chip + section label.
  const SectionGlyph = getSectionGlyph(page.slugs[0] ?? "");
  const sectionLabel = slugLabel(page.slugs[0] ?? "");
  const lastModified =
    page.data.lastModified instanceof Date
      ? page.data.lastModified
      : undefined;
  const hostIcon = HOST_PAGE_ICONS[page.url];
  // Restore Fumadocs' built-in prev/next footer nav: the flux DocsPage `footer`
  // does NOT auto-derive neighbours — they must be passed explicitly. The old
  // `footer={{ children }}` override silently dropped prev/next site-wide.
  const neighbours = findNeighbour(source.pageTree, page.url);

  // Real schema.org/proficiencyLevel only defines "Beginner" | "Expert" (no
  // "Intermediate"), so a skill's "medium" complexity is deliberately left
  // unset here rather than forced into either bucket -- see the "never
  // inferred or guessed" rule on techArticleNode's own dependencies/
  // proficiencyLevel params.
  const skillMeta = skillSlug ? SKILLS[skillSlug] : undefined;
  const proficiencyLevel: "Beginner" | "Expert" | undefined =
    skillMeta?.complexity === "low"
      ? "Beginner"
      : skillMeta?.complexity === "high" || skillMeta?.complexity === "max"
        ? "Expert"
        : undefined;
  const dependencies =
    skillMeta?.skills && skillMeta.skills.length > 0
      ? skillMeta.skills.join(", ")
      : undefined;

  // Build-time "Related" block on skill/agent/hook reference pages:
  // deterministic scorer over the link graph (lib/related-pages), optional
  // Jev re-rank behind ORK_SITE_JEV_RERANK. Empty for non-reference pages.
  const related = await getRelatedPages({
    url: page.url,
    title: page.data.title,
  });

  // Only pages whose body shows the same questions get a FAQPage node.
  const faqs = DOCS_PAGE_FAQS[page.slugs.join("/")];

  // A single self-contained @graph per page rather than techArticleNode's
  // bare {"@id": ...} references to Organization/Person nodes emitted only on
  // /about, /compare and the homepage: real-world structured-data consumers
  // (Google's Rich Results Test included) evaluate each page's JSON-LD in
  // isolation and do not fetch other pages to resolve an @id, so referencing
  // an entity this page never emits itself would ship an unresolvable
  // reference on every one of the ~270 docs pages. Emitting the minimal
  // Organization + Person nodes alongside keeps every page's structured data
  // genuinely self-contained.
  const structuredDataGraph = {
    "@context": "https://schema.org",
    "@graph": [
      organizationNode(),
      personNode(),
      ...(faqs ? [faqPageNode(faqs)] : []),
      techArticleNode({
        headline: page.data.title,
        description: page.data.description ?? page.data.title,
        path: `/docs/${page.slugs.join("/")}`,
        ...(lastModified ? { dateModified: lastModified.toISOString() } : {}),
        ...(dependencies ? { dependencies } : {}),
        ...(proficiencyLevel ? { proficiencyLevel } : {}),
      }),
      breadcrumbNode([
        { name: SITE.name, url: SITE.domain },
        { name: "Docs", url: `${SITE.domain}/docs` },
        {
          name: page.data.title,
          url: `${SITE.domain}/docs/${page.slugs.join("/")}`,
        },
      ]),
    ],
  };

  return (
    <DocsPage
      toc={page.data.toc}
      full={page.data.full}
      // Deep reference paths truncated every crumb to "Ref..." at 390 (QA N04);
      // let the trail wrap instead of clipping each item.
      breadcrumb={{
        enabled: true,
        className: "flex-wrap gap-y-1 [&>a]:whitespace-normal [&>span]:whitespace-normal",
      }}
      // The popover trigger's name starts with the text it shows (WCAG 2.5.3),
      // and `title` says what the control is. TocPopoverRole hides the progress
      // ring, whose value screen readers heard first (QA #20).
      // Its <header> also sat outside any landmark, so below xl every docs page
      // had two banners (axe landmark-no-duplicate-banner). Inside a
      // navigation landmark a <header> is not a banner.
      tableOfContentPopover={{
        container: { role: "navigation", "aria-label": "On this page" },
        trigger: { title: "Table of contents" },
      }}
      // The desktop TOC was a plain div, so axe counted every entry as content
      // outside any landmark (region). Make it the page's own navigation.
      tableOfContent={{ container: { role: "navigation", "aria-labelledby": "toc-title" } }}
      footer={{
        items: neighbours,
        children: (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <EditOnGitHub
              href={`${SITE.github}/edit/main/docs/site/content/docs/${page.slugs.join("/")}.mdx`}
            />
            {lastModified ? <PageLastUpdate date={lastModified} /> : null}
          </div>
        ),
      }}
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredDataGraph) }}
      />
      <div className="relative">
        {SectionGlyph ? (
          <div aria-hidden="true" className="mb-3 flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-fd-primary/25 bg-fd-primary/10 text-fd-primary [&_svg]:h-4 [&_svg]:w-4">
              <SectionGlyph />
            </span>
            <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-fd-muted-foreground">
              {sectionLabel}
            </span>
          </div>
        ) : null}
        <DocsTitle>
          {hostIcon ? (
            <span className="inline-flex items-center gap-2.5">
              <HostMark host={hostIcon} className="size-6 shrink-0" />
              {page.data.title}
            </span>
          ) : (
            page.data.title
          )}
        </DocsTitle>
        {/* Skill pages: the dossier below is the description's single home. */}
        {skillSlug ? null : (
          <DocsDescription>{page.data.description}</DocsDescription>
        )}
      </div>
      {skillSlug ? <SkillDossier slug={skillSlug} /> : null}
      {/* The shape of the skill, above the verbatim SKILL.md body below. */}
      {skillSlug ? <SkillFlow slug={skillSlug} /> : null}
      <TocPopoverRole />
      <DocsBody>
        <MDX
          components={{
            ...defaultMdxComponents,
            // DocsTitle above is the page's one H1; a body "# " renders as H2.
            h1: ContentH1,
            pre: TrackedCodeBlock,
            table: DocsTable,
            HookEventTable,
            ContextualSkillSidebar: LazyContextualSkillSidebar,
            SkillDependencyGraph: LazySkillDependencyGraph,
            SkillRecommender: LazySkillRecommender,
          }}
        />
        <GeorgeDivider />
      </DocsBody>
      <RelatedPages items={related} />
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(props: {
  params: Promise<{ slug?: string[] }>;
}) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const slugPath = params.slug?.join("/") ?? "";
  const url = docsHtmlCanonical(params.slug ?? []);
  // The Markdown twin of THIS page. Every /docs/* path has one: mdTarget() in
  // middleware.ts rewrites `/docs/<slug>.md` to /api/md/<slug>, and the docs
  // index (`/docs`, empty slug) to /api/md. Built from slugPath rather than
  // `url` so the index does not produce a "/docs/.md" with an empty segment.
  const markdownUrl = slugPath
    ? `${SITE.domain}/docs/${slugPath}.md`
    : `${SITE.domain}/docs.md`;

  // A page with `seoTitle` sets the full search result title. It already
  // names OrchestKit, so it skips the "%s | OrchestKit" template. A page
  // without it keeps the short `title` plus the template.
  // Every docs title is now built whole by docsSearchTitle (30 to 60
  // characters, says what the page is), so it is absolute, and the meta
  // description is fitted to 140 to 160 characters with a number. The page's
  // own frontmatter description stays the Markdown twin's text.
  const slug = params.slug ?? [];
  const searchTitle = docsSearchTitle(slug, page.data.title, page.data.seoTitle);
  const searchDescription = docsSearchDescription(slug, page.data.description);
  const socialTitle = page.data.seoTitle ?? page.data.title;

  return {
    title: { absolute: searchTitle },
    description: searchDescription,
    openGraph: {
      title: socialTitle,
      description: searchDescription,
      url,
      siteName: SITE.name,
      type: "article",
      images: [`/api/og/${params.slug?.join("/") ?? ""}`],
    },
    twitter: {
      card: "summary_large_image",
      title: socialTitle,
      description: searchDescription,
    },
    alternates: {
      canonical: url,
      types: { "text/markdown": markdownUrl },
    },
  };
}
