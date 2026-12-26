"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import type { Release, ReleasePage } from "@/lib/changelog-archive";
import { formatChangelogDate } from "@/lib/changelog-format";
import styles from "./changelog-rail.module.css";

const repository = "https://github.com/yonatangross/orchestkit";
const filters = { all: "All", act: "You need to do something", new: "New for you" };
const labels: Record<string, string> = {
  read: "Read before you update", breaking: "Breaking change", new: "New",
};

function SkillMoves({ moves }: { moves: string[][] }) {
  return (
    <table aria-label="Removed skills and replacements">
      <thead><tr><th scope="col">Before</th><th scope="col">Now</th></tr></thead>
      <tbody>{moves.map(([before, now]) => (
        <tr key={before}>
          <td><code>/ork:{before}</code></td>
          <td>{now.startsWith("/") ? <code>{now}</code> : now}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

function Inline({ text }: { text: string }) {
  return text.split("`").map((part, i) => i % 2 ? <code key={i}>{part}</code> : part);
}

function Changes({ rows }: { rows: Release["also"] }) {
  if (!rows.length) return null;
  return (
    <ul>{rows.map(({ title, note, pr }, i) => (
      <li key={i}>
        <Inline text={title} />{note && <>. <Inline text={note} /></>}
        {pr && <> <a href={`${repository}/pull/${pr}`}>#{pr}</a></>}
      </li>
    ))}</ul>
  );
}

function VersionRow({ entry, position, total }: { entry: Release; position: number; total: number }) {
  const { version, date, kind, title, metric, hood, actions } = entry;
  const preview = entry.description ? entry.also : entry.also.slice(0, 2);
  const more = entry.also.slice(preview.length);
  return (
    <article id={version} tabIndex={0} aria-labelledby={`title-${version}`} aria-posinset={position} aria-setsize={total}>
      <div className={styles.meta}>
        <a href={`#${version}`}>{version}</a>
        <time dateTime={date}>{formatChangelogDate(date)}</time>
      </div>
      <div>
        {labels[kind] && <span className={styles.tag} data-kind={kind}>{labels[kind]}</span>}
        <h2 id={`title-${version}`} className={title === version ? "sr-only" : undefined}>
          {title !== version && <span className="sr-only">{version} </span>}
          <Inline text={title} />
        </h2>
        {metric && <div className={styles.metric}>
          <s><span className="sr-only">Before </span>{metric[0].toLocaleString("en-US")}</s>
          <strong><span className="sr-only">Now </span>{metric[1].toLocaleString("en-US")}</strong>
          <span>{metric[2]}</span>
        </div>}
        {entry.breakingLines.map(line => <p key={line}><Inline text={line} /></p>)}
        {entry.description && <p><Inline text={entry.description} /></p>}
        {entry.summary?.map(({ label, text }) => (
          <p key={label}><strong>{label}</strong> <Inline text={text} /></p>
        ))}
        <Changes rows={preview} />
        {(actions.length > 0 || entry.moves) && (
          <div className={styles.action}>
            <b>What to do</b>
            {/* docs-facts-ignore: dated count of one past release */ entry.moves && <><p>Of the 16 removed skills, only 10 were commands you could type. The other 6 ran internally.</p><SkillMoves moves={entry.moves} /></>}
            {entry.breaking?.map(item => <p key={item.what}><Inline text={item.what} /></p>)}
            {actions.map(action => <div key={action}><Inline text={action} /></div>)}
            {entry.breaking?.map(item => (
              <div key={item.what}>
                <Inline text={item.check} />
                {item.links?.map(link => <span key={link.href}> <a href={link.href}>{link.label}</a></span>)}
              </div>
            ))}
          </div>
        )}
        {more.length > 0 && <details>
          <summary>{more.length} more {more.length === 1 ? "change" : "changes"}</summary>
          <Changes rows={more} />
        </details>}
        {hood.length > 0 && <details>
          <summary>{hood.length} {hood.length === 1 ? "change" : "changes"} inside the project</summary>
          <Changes rows={hood} />
        </details>}
        {entry.published && <a href={`${repository}/releases/tag/v${version}`}>Release on GitHub</a>}
        {entry.compareUrl && <a href={entry.compareUrl}>Full diff on GitHub</a>}
        {entry.leadPr && <> <a href={`${repository}/pull/${entry.leadPr}`}>#{entry.leadPr}</a></>}
      </div>
    </article>
  );
}

function hashVersion() {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return "";
  }
}

function focusVersion(version: string) {
  const article = document.getElementById(version);
  if (!article?.matches("article")) return false;
  article.focus({ preventScroll: true });
  article.scrollIntoView({ block: "start" });
  return true;
}

export function ChangelogRail({ initial }: { initial: ReleasePage }) {
  const [page, setPage] = useState<ReleasePage & { nextOffset?: number }>(initial);
  const focusFirst = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const focusRetryResult = useRef(false);
  const status = useRef<HTMLDivElement>(null);
  const appendStart = useRef(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [target, setTarget] = useState("");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { resolvedTheme, setTheme } = useTheme();

  useEffect(() => {
    function sync() {
      const version = hashVersion();
      if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || focusVersion(version)) return;
      setTarget(version);
      setOffset(0);
      setFilter("all");
      setQuery("");
    }
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    if (!offset && !query && filter === "all" &&
        (!target || initial.entries.some(entry => entry.version === target))) {
      setFailed(false);
      setPage(initial);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, filter, offset: String(offset), version: target });
        const response = await fetch(`/api/changelog?${params}`, { signal });
        if (!response.ok) throw new Error();
        const result: ReleasePage = await response.json();
        if (signal.aborted) return;
        focusRetryResult.current = retryButton.current !== null && document.activeElement === retryButton.current;
        setFailed(false);
        setPage(previous => {
          if (!offset) return result;
          // Adjacent cached pages can overlap after a new release. Advance
          // by the server page size even when some rows were already shown.
          const seen = new Set(previous.entries.map(entry => entry.version));
          return {
            ...result, offset: previous.offset, nextOffset: result.offset + result.entries.length,
            entries: [...previous.entries, ...result.entries.filter(entry => !seen.has(entry.version))],
          };
        });
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }, query && !offset ? 200 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [initial, query, filter, target, offset, retry]);

  useEffect(() => {
    if (focusRetryResult.current || (focusFirst.current && page === initial)) {
      focusRetryResult.current = false;
      focusFirst.current = false;
      const entry = page.entries[offset ? appendStart.current : 0];
      if (entry) focusVersion(entry.version);
      else status.current?.focus();
      return;
    }
    const version = target || (offset ? page.entries[appendStart.current]?.version : "");
    if (version) focusVersion(version);
  }, [target, page, offset, initial]);

  function reset() {
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setTarget("");
    setOffset(0);
  }

  const next = page.nextOffset ?? page.offset + page.entries.length;
  return (
    <div className={styles.rail}>
      <div className={styles.bar}>
        {Object.entries(filters).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={filter === key}
            onClick={() => { reset(); setFilter(key); }}>{label}</button>
        ))}
        <input type="search" maxLength={100} aria-label="Search releases" placeholder="Search releases" value={query}
          onChange={event => { reset(); setQuery(event.target.value); }} />
        <button type="button" data-theme-toggle onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
          <span className="hidden dark:inline">Light</span><span className="dark:hidden">Dark</span>
        </button>
      </div>
      <div role="status" ref={status} tabIndex={-1}><span className={failed || loading || !page.total ? undefined : "sr-only"}>
        {loading ? "Loading releases" : failed ? "Could not load releases." :
          page.total ? `Showing ${page.entries.length} of ${page.total} releases` : "No matching releases."}
      </span></div>
      {failed && <button type="button" ref={retryButton} aria-disabled={loading}
        onClick={() => {
          if (loading) return;
          setLoading(true);
          setRetry(n => n + 1);
        }}>Try again</button>}
      {page.offset > 0 && !failed && <button type="button" disabled={loading} onClick={() => { focusFirst.current = true; reset(); }}>
        Show newer releases
      </button>}
      {(!failed || offset > 0) && page.entries.length > 0 && <div role="feed" aria-label="Changelog" aria-busy={loading}
        onKeyDown={event => {
          if (event.key !== "PageDown" && event.key !== "PageUp") return;
          const article = (event.target as HTMLElement).closest("article");
          const neighbor = event.key === "PageDown" ? article?.nextElementSibling : article?.previousElementSibling;
          if (neighbor instanceof HTMLElement) {
            event.preventDefault();
            neighbor.focus();
          }
        }}>
        {page.entries.map((entry, index) => (
          <VersionRow key={entry.version} entry={entry} position={page.offset + index + 1} total={page.total} />
        ))}
      </div>}
      <div className={styles.older}>
        <h2>Older versions</h2>
        {!failed && next < page.total && <button type="button" disabled={loading}
          onClick={() => { appendStart.current = page.entries.length; setTarget(""); setOffset(next); }}>Show older releases</button>}
        <a href={repository + "/releases"}>All releases on GitHub</a>
        <a href={repository + "/blob/main/CHANGELOG.md"}>Full CHANGELOG.md</a>
      </div>
    </div>
  );
}
