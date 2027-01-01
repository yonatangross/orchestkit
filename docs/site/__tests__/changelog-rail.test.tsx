import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChangelogPage from "@/app/(home)/changelog/page";
import { GET } from "@/app/api/changelog/route";
import { ChangelogRail } from "@/components/changelog-rail";
import { releasePage, releaseView } from "@/lib/changelog-archive";
import { CHANGELOG_ENTRIES } from "@/lib/generated/changelog-data";
import unpublished from "@/lib/versions-without-release.json";
import { ChangelogTimeline } from "@/components/changelog-timeline";

const first = releasePage();
const olderVersion = CHANGELOG_ENTRIES[first.entries.length].version;
const encodedOlderHash = `#${olderVersion.replaceAll(".", "%2E")}`;

function setHash(hash: string) {
  window.history.replaceState(null, "", `/changelog${hash}`);
}

function changeHash(hash: string) {
  act(() => {
    setHash(hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) =>
    GET(new Request(new URL(path, "https://orchestkit.dev")))));
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ChangelogRail fragments", () => {
  it("keeps the default feed on a malformed initial fragment", () => {
    setHash("#%");
    render(<ChangelogRail initial={first} />);
    const feed = within(screen.getByRole("feed", { name: "Changelog" }));
    expect(feed.getAllByRole("article")).toHaveLength(9);
    expect(screen.getByRole("button", { name: /older releases/ })).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders and scrolls to a percent-encoded older release", async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    setHash(encodedOlderHash);
    render(<ChangelogRail initial={first} />);
    await waitFor(() => expect(document.getElementById(olderVersion)).toBeVisible());
    // The scroll runs in an effect, just after the row is in the page.
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: "start" }));
    expect(scroll.mock.contexts).toContain(document.getElementById(olderVersion));
  });

  it("ignores malformed and skip links without losing the loaded page", async () => {
    setHash(encodedOlderHash);
    render(<ChangelogRail initial={first} />);
    await waitFor(() => expect(document.getElementById(olderVersion)).toBeVisible());
    changeHash("#%E0%A4");
    changeHash("#main-content");
    changeHash(encodedOlderHash);
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show newer releases" }));
    expect(screen.getAllByRole("article")[0].id).toBe(first.entries[0].version);
    expect(screen.getAllByRole("article")[0]).toHaveFocus();
    changeHash(encodedOlderHash);
    await waitFor(() => expect(document.getElementById(olderVersion)).toBeVisible());
  });

  it("renders the docs embed immediately and resolves its old anchors", async () => {
    render(<ChangelogTimeline />);
    expect(screen.getAllByRole("article")).toHaveLength(9);
    expect(fetch).not.toHaveBeenCalled();
    changeHash("#7.0.0-rc.1");
    await waitFor(() => expect(document.getElementById("7.0.0-rc.1")).toBeVisible());
  });
});

describe("one release list", () => {
  it("sends only one page and renders each version and permalink once", () => {
    const { container } = render(<ChangelogPage />);
    expect(screen.getAllByRole("feed")).toHaveLength(1);
    expect(screen.getAllByRole("article").map(node => node.id)).toEqual(
      CHANGELOG_ENTRIES.slice(0, 9).map(entry => entry.version));
    for (const entry of first.entries) {
      expect(container.querySelectorAll(`a[href="#${entry.version}"]`)).toHaveLength(1);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(first.entries.map(entry => entry.version)).not.toContain(olderVersion);
    expect(JSON.stringify(first).length).toBeLessThan(30_000);
    const source = readFileSync(resolve(__dirname, "../components/changelog-rail.tsx"), "utf8");
    expect(source).not.toContain("generated/changelog-data");
    expect(source).not.toMatch(/import (?!type).*from "@\/lib\/changelog-archive"/);
  });

  it("paginates through every distinct version in date order and only links published tags", () => {
    const entries = [];
    for (let offset = 0; offset < first.total; offset += offset ? 27 : 9) {
      const page = releasePage(new URLSearchParams({ offset: String(offset) }));
      expect(page.entries).toHaveLength(Math.min(first.total - offset, offset ? 27 : 9));
      entries.push(...page.entries);
    }
    const versions = entries.map(entry => entry.version);
    expect(versions.length).toBeGreaterThanOrEqual(787);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual(CHANGELOG_ENTRIES.map(entry => entry.version));
    expect(versions).toEqual(expect.arrayContaining(["9.8.1", "7.0.0-rc.1"]));
    expect(entries.every((entry, i) => !i || entry.date <= entries[i - 1].date)).toBe(true);
    expect(JSON.stringify(CHANGELOG_ENTRIES)).not.toMatch(/\[deploy\]/i);
    expect(entries.filter(e => !e.published).map(e => e.version).sort()).toEqual([...unpublished].sort());
    expect(unpublished).toHaveLength(104);
    const missing = entries.find(e => !e.published && e.compareUrl)!;
    render(<ChangelogRail initial={{ entries: [missing], offset: 0, total: 1 }} />);
    expect(screen.queryByRole("link", { name: "Release on GitHub" })).toBeNull();
    expect(screen.getByRole("link", { name: "Full diff on GitHub" })).toHaveAttribute("href", missing.compareUrl);
  });

  it("moves keyboard focus between articles and keeps internal details closed", () => {
    render(<ChangelogRail initial={first} />);
    const [start, second] = screen.getAllByRole("article");
    start.focus();
    fireEvent.keyDown(start, { key: "PageDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "PageUp" });
    expect(start).toHaveFocus();
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
  });

  it("appends a page and searches the archive independently of loaded pages", async () => {
    render(<ChangelogRail initial={first} />);
    fireEvent.click(screen.getByRole("button", { name: /older releases/ }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(36));
    changeHash(encodedOlderHash);
    changeHash("#main-content");
    changeHash("");
    expect(screen.getAllByRole("article")).toHaveLength(36);
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "7.0.0-rc.1" } });
    await waitFor(() => expect(document.getElementById("7.0.0-rc.1")).toBeVisible());
    expect(document.getElementById(first.entries[0].version)).toBeNull();
  });

  it("skips a cached overlap and advances by the number of rows received", async () => {
    const cached = releasePage(new URLSearchParams({ offset: "9" }));
    cached.entries[0] = first.entries[8];
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(cached));
    render(<ChangelogRail initial={first} />);
    fireEvent.click(screen.getByRole("button", { name: /older releases/ }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(35));
    expect(document.querySelectorAll(`article[id='${first.entries[8].version}']`)).toHaveLength(1);
    expect(document.getElementById(cached.entries[1].version)).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: /older releases/ }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(62));
    expect(vi.mocked(fetch).mock.calls[1][0]).toContain("offset=36");
  });

  it("finds every source breaking section, including multiline changes, in the action filter", () => {
    const source = readFileSync(resolve(__dirname, "../../../CHANGELOG.md"), "utf8");
    const versions = source.split(/^## /m).filter(block => /^### (?:⚠️?\s*)?breaking changes\b/im.test(block))
      .map(block => block.match(/^\[([^\]]+)\]/)![1]);
    expect(versions).toEqual(expect.arrayContaining([
      "12.0.0", "11.0.0", "10.0.0-alpha", "9.0.0", "8.0.0", "7.95.0", "7.42.0", "7.0.0", "6.7.1",
    ]));
    const filtered = [];
    for (let offset = 0; ; ) {
      const page = releasePage(new URLSearchParams({ filter: "act", offset: String(offset) }));
      filtered.push(...page.entries);
      offset += page.entries.length;
      if (!page.entries.length || offset >= page.total) break;
    }
    for (const version of versions) {
      const entry = filtered.find(row => row.version === version);
      expect(entry?.kind, version).toBe("breaking");
      expect(entry?.breakingLines.length).toBeGreaterThan(0);
    }
    expect(filtered.find(e => e.version === "7.95.0")?.breakingLines[0]).toContain("uncommitted-work-reminder");
    expect(filtered.some(e => e.version === "12.4.0")).toBe(false);
    expect(filtered.find(e => e.version === "12.2.1")?.actions[0]).toContain("--fix");
    expect(filtered.find(e => e.version === "12.2.0")?.actions[0]).toContain("2.1.350");
    render(<ChangelogRail initial={{ entries: filtered, total: filtered.length, offset: 0 }} />);
    const ten = document.getElementById("10.0.0")!;
    expect(ten).toHaveTextContent("Breaking change");
    expect(ten).toHaveTextContent("formerly invoked as /ork:quickviz is now /ork:glyph");
    const six = document.getElementById("6.0.0")!;
    expect(six).toHaveTextContent("Breaking change");
    expect(six).toHaveTextContent("Reorganized plugins from 26 granular plugins");
    expect(six).toHaveTextContent("orkl (119 skills)");
    expect(document.getElementById("7.95.0")?.querySelector("h2")).toHaveTextContent("src/monitors/");
    expect(document.getElementById("12.2.1")).toHaveTextContent("vulnerability scan script in the security-patterns skill");
    expect(screen.getAllByText("Breaking change").length).toBeGreaterThanOrEqual(versions.length);
  });

  it("publishes a future breaking release without requiring a notes file or snapshot edit", () => {
    const entry = releaseView({
      version: "13.0.0", date: "2030-01-01", compareUrl: "", breaking: ["Example migration"],
      sections: [{ type: "added", heading: "Features", items: ["example"] }],
    });
    expect(entry).toMatchObject({ kind: "breaking", act: true, published: true });
    render(<ChangelogRail initial={{ entries: [entry], total: 1, offset: 0 }} />);
    expect(screen.getByText("Example migration")).toBeVisible();
    expect(screen.getByRole("link", { name: "Release on GitHub" }).getAttribute("href")).toMatch(/v13\.0\.0$/);
  });

  it("flags a stable major without notes and keeps code in linked breaking text", () => {
    const fixture = {
      version: "14.0.0", date: "2031-01-01", compareUrl: "",
      sections: [{ type: "added" as const, heading: "Features", items: ["example"] }],
    };
    expect(releaseView(fixture)).toMatchObject({ kind: "read", act: true });
    expect(releaseView({ ...fixture, version: "14.0.0-alpha" }).kind).toBe("new");
    const linked = releaseView({ ...fixture, breaking: ["**Use** [the guide](url) for `example`"] });
    expect(linked.breakingLines).toEqual(["Use the guide for `example`"]);
  });

  it("orders same-day releases numerically and places the stable tag after the candidate in time", () => {
    const versions = CHANGELOG_ENTRIES.map(entry => entry.version);
    for (const [newer, older] of [["7.52.0", "7.51.0"], ["6.2.0", "6.1.5"], ["7.0.0", "7.0.0-rc.1"]]) {
      expect(versions.indexOf(newer)).toBeLessThan(versions.indexOf(older));
    }
    expect(CHANGELOG_ENTRIES.find(e => e.version === "7.0.0")?.date).toBe("2026-03-03");
  });

  it("retries older releases once on a double click and focuses the first new release", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    render(<ChangelogRail initial={first} />);
    fireEvent.click(screen.getByRole("button", { name: "Show older releases" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(document.getElementById(olderVersion)).toHaveFocus());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("hides stale filter results on failure and retries", async () => {
    const pending = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(pending.promise);
    render(<ChangelogRail initial={first} />);
    fireEvent.click(screen.getByRole("button", { name: "You need to do something" }));
    expect(screen.getByText("Loading releases")).toBeVisible();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("article")).toBeNull();
    retry.focus();
    fireEvent.click(retry);
    expect(screen.getByText("Loading releases")).toBeVisible();
    expect(screen.queryByRole("article")).toBeNull();
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.click(retry);
    pending.reject(new Error("still offline"));
    expect(await screen.findByText("Could not load releases.")).toBeVisible();
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "false");
    expect(screen.queryByRole("article")).toBeNull();
    fireEvent.click(retry);
    expect(retry).toHaveFocus();
    await waitFor(() => expect(document.getElementById("12.2.1")).toBeVisible());
    expect(screen.getAllByRole("article")[0]).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(document.getElementById("12.4.0")).toBeNull();
  });

  it("preserves a query on a loaded permalink and announces empty matches", async () => {
    render(<ChangelogRail initial={first} />);
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "7.0.0-rc.1" } });
    await waitFor(() => expect(document.getElementById("7.0.0-rc.1")).toBeVisible());
    changeHash("#7.0.0-rc.1");
    expect(input).toHaveValue("7.0.0-rc.1");
    fireEvent.change(input, { target: { value: "nonexistent-version-xyz" } });
    expect(await screen.findByText("No matching releases.")).toBeVisible();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("bounds queries, caches public responses and normalizes bad parameters", async () => {
    const get = (params: string) => GET(new Request("https://orchestkit.dev/api/changelog?" + params));
    const response = get("offset=-4&filter=invalid&version=unknown");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(await response.json()).toEqual(JSON.parse(JSON.stringify(first)));
    expect((await get("offset=999999").json()).entries).toEqual([]);
    expect((await get("offset=bad").json()).offset).toBe(0);
    expect((await get("q=" + "+".repeat(100) + "unknown").json()).total).toBe(first.total);
  });

  it("capitalizes only the first character of unreviewed source titles", () => {
    const fixture = {
      version: "1.2.3", date: "2026-01-01", compareUrl: "",
      sections: [{ type: "fixed" as const, heading: "Bug Fixes",
        items: ["**site:** keep MCP and pnpm", "fix a URL", "**ci:** check macOS", "pnpm install", "claude plugin eval suite"] }],
    };
    const view = releaseView(fixture);
    expect(view.title).toBe("Keep MCP and pnpm");
    expect(view.also[0].title).toBe("Fix a URL");
    expect(view.also[1].title).toBe("pnpm install");
    expect(view.also[2].title).toBe("Claude plugin eval suite");
    expect(view.hood[0].title).toBe("Check macOS");
  });

  it("filters on required actions and new features and restores the default view", async () => {
    render(<ChangelogRail initial={first} />);
    for (const [filter, name] of [["act", "You need to do something"], ["new", "New for you"]]) {
      const button = screen.getByRole("button", { name });
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => expect(screen.getAllByRole("article").map(el => el.id)).toEqual(
        releasePage(new URLSearchParams({ filter })).entries.map(e => e.version)));
    }
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getAllByRole("article")[0].id).toBe(first.entries[0].version);
  });

  it("shows all ten removed commands and folds internal work", () => {
    const initial = releasePage(new URLSearchParams({ version: "12.0.0" }));
    render(<ChangelogRail initial={initial} />);
    const table = within(screen.getByRole("table", { name: /Removed skills/ }));
    expect(screen.getByText(/The other 6 ran internally/)).toBeVisible();
    expect(table.getAllByRole("row")).toHaveLength(11);
    expect(table.getByText(/testing-e2e$/).closest("tr")).toHaveTextContent("/ork:cover");
    expect(table.getByText(/telemetry-inspect$/).closest("tr")).toHaveTextContent("Removed in 13.0.0");
    expect(table.queryByText("/ork:analytics")).toBeNull();
    expect(table.getByText(/:dream$/).closest("tr")).toHaveTextContent("/ork:memory dream");
    const reviewed = CHANGELOG_ENTRIES.find(entry => entry.version === "11.0.0")!;
    const row = document.getElementById(reviewed.version)!;
    expect(row.querySelector("details")?.open).toBe(false);
    expect(row.querySelector("summary")).toHaveTextContent("7 changes inside the project");
    expect(row.querySelector("h2")).toHaveTextContent(releaseView(reviewed).title);
    expect(row).toHaveTextContent("claude update");
  });
});
