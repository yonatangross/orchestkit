import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { BRAND, SITE } from "@/lib/constants";

export const baseOptions: BaseLayoutProps = {
  nav: {
    // The logo goes to the home page. fumadocs defaults to "/" already; it is
    // set here so a layout change cannot drop it silently.
    url: "/",
    // The mark is the flat gold conductor (operator, 2026-12-05), which
    // replaced the George head crop in the nav. George stays as hero art.
    // <use> rather than <img>, so the tile and figure colours come from the
    // design tokens and follow the site theme toggle. One-color wordmark; the
    // split gradient "Kit" read as a second brand.
    title: (
      <span className="inline-flex items-center gap-2.5 font-semibold tracking-tight text-fd-foreground">
        <svg
          data-brand-mark
          aria-hidden="true"
          viewBox="0 0 64 64"
          width={30}
          height={30}
          // The dark tile is the page ground colour, so the hairline ring is
          // what draws its edge.
          className="shrink-0 rounded-md ring-1 ring-fd-border [--mark-figure:var(--ref-color-gold-l700-deep)] [--mark-tile:var(--ref-color-paper-l950)] dark:[--mark-figure:var(--ref-color-gold-l700)] dark:[--mark-tile:var(--ref-color-plum-ground)]"
        >
          <use href={`${BRAND.mark}#mark`} />
        </svg>
        <span>OrchestKit</span>
      </span>
    ),
  },
  themeSwitch: {
    enabled: true,
    mode: "light-dark-system",
  },
  links: [
    {
      type: "menu",
      // No url on a "menu" item: fumadocs renders the url as a link inside the
      // trigger button (axe nested-interactive). Each menu lists its index page.
      text: "Docs",
      items: [
        { text: "Get started", url: "/docs/getting-started", description: "Install OrchestKit in Claude Code or another agent." },
        { text: "First 10 minutes", url: "/docs/getting-started/first-10-minutes", description: "A guided first session." },
        { text: "Overview", url: "/docs/foundations/overview", description: "How skills, agents and hooks fit together." },
        { text: "Skills", url: "/docs/skills", description: "Reusable workflows you call by name." },
        { text: "Agents", url: "/docs/agents", description: "Specialists the skills hand work to." },
        { text: "Hooks", url: "/docs/hooks", description: "Gates that run on every tool call." },
        { text: "Memory", url: "/docs/memory", description: "What carries over between sessions." },
        { text: "Guides", url: "/docs/guides", description: "Stack and host specific walkthroughs." },
        { text: "What's new in v11", url: "/docs/whats-new-v11", description: "The changes in this release." },
        { text: "Troubleshooting", url: "/docs/troubleshooting", description: "Fixes for common problems." },
      ],
    },
    {
      type: "menu",
      text: "Cookbook",
      items: [
        { text: "All recipes", url: "/docs/cookbook", description: "Every recipe on one page." },
        { text: "Implement a feature", url: "/docs/cookbook/implement-feature" },
        { text: "Claude Design to PR", url: "/docs/cookbook/claude-design-handoff" },
        { text: "Review a pull request", url: "/docs/cookbook/review-pr" },
        { text: "Fix a GitHub issue", url: "/docs/cookbook/fix-github-issue" },
        { text: "Task management", url: "/docs/cookbook/task-management" },
        { text: "Set up memory", url: "/docs/cookbook/setup-memory" },
        { text: "Create a demo video", url: "/docs/cookbook/create-demo-video" },
        { text: "Run a security audit", url: "/docs/cookbook/security-audit" },
      ],
    },
    {
      type: "menu",
      text: "Reference",
      items: [
        { text: "All reference", url: "/docs/reference", description: "Every skill, agent and hook." },
        { text: "Skills", url: "/docs/reference/skills" },
        { text: "Agents", url: "/docs/reference/agents" },
        { text: "Hooks", url: "/docs/reference/hooks" },
        { text: "Slash commands", url: "/docs/commands", description: "The user-invocable skills, by name." },
        { text: "MCP server", url: "/docs/mcp", description: "Search and read the docs from your agent." },
      ],
    },
    {
      text: "Changelog",
      url: "/changelog",
      active: "url",
    },
    {
      text: "Community",
      url: "/community",
    },
    {
      text: "About",
      url: "/about",
      active: "url",
    },
    // Declared here instead of `githubUrl`: fumadocs renders that icon as an
    // unlabeled svg role="img" (axe svg-img-alt, serious, on every page). The
    // same icon, aria-hidden, inside a link labelled "GitHub".
    {
      type: "icon",
      url: SITE.github,
      text: "GitHub",
      label: "GitHub",
      external: true,
      icon: (
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
      ),
    },
  ],
};
