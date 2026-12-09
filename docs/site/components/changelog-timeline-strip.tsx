import type { ChangelogEntry } from "@/lib/generated/changelog-data";
import { formatChangelogDate, releaseKind } from "@/lib/changelog-format";

/**
 * V6: the last releases as a strip. Horizontal from 640px, vertical below.
 * A major release gets a larger red dot; the newest release is the current
 * page position. `upcoming` is a version with an open release PR, drawn
 * dashed; it is passed in, never invented.
 */
export function ReleaseTimelineStrip({
  entries,
  upcoming,
}: {
  entries: ChangelogEntry[];
  upcoming?: string;
}) {
  const items = [...entries].reverse();
  const latest = entries[0]?.version;
  return (
    <nav aria-label="Recent releases" data-changelog-timeline>
      <ol className="m-0 flex list-none flex-col p-0 sm:flex-row">
        {items.map((e, i) => {
          const major = releaseKind(e.version) === "major";
          return (
            <li key={e.version} className="relative flex-1 pb-4 pl-8 sm:pb-0 sm:pl-0 sm:pt-6 sm:text-center">
              <span
                aria-hidden="true"
                className={`absolute top-[7px] hidden h-0 border-t-2 border-fd-border sm:block ${i === 0 ? "left-1/2" : "left-0"} ${i === items.length - 1 && !upcoming ? "right-1/2" : "right-0"}`}
              />
              <span
                aria-hidden="true"
                className="absolute left-0 top-1 z-10 h-4 w-4 rounded-full border-2 sm:left-[calc(50%-8px)] sm:top-0"
                style={{
                  background: major ? "var(--color-fd-error)" : "var(--color-fd-card)",
                  borderColor: major ? "var(--color-fd-error)" : "var(--color-fd-muted-foreground)",
                  transform: major ? "scale(1.25)" : undefined,
                }}
              />
              {i > 0 ? (
                <span aria-hidden="true" className="absolute left-[7px] top-[-8px] h-4 border-l-2 border-fd-border sm:hidden" />
              ) : null}
              <a
                href={`#${e.version}`}
                aria-current={e.version === latest ? "true" : undefined}
                aria-label={`${e.version} ${releaseKind(e.version)}, ${formatChangelogDate(e.date)}`}
                className={`block p-1 text-[13px] no-underline text-fd-foreground ${e.version === latest ? "font-bold" : ""}`}
              >
                {e.version}
                <br />
                <span className="text-[11px] font-normal text-fd-muted-foreground">{formatChangelogDate(e.date)}</span>
              </a>
            </li>
          );
        })}
        {upcoming ? (
          <li className="relative flex-1 pl-8 sm:pl-0 sm:pt-6 sm:text-center">
            <span aria-hidden="true" className="absolute left-0 right-1/2 top-[7px] hidden h-0 border-t-2 border-dashed border-fd-border sm:block" />
            <span aria-hidden="true" className="absolute left-0 top-1 z-10 h-4 w-4 rounded-full border-2 border-dashed border-fd-muted-foreground sm:left-[calc(50%-8px)] sm:top-0" />
            <span className="block p-1 text-[11px] text-fd-muted-foreground">
              {upcoming}
              <br />
              not released
            </span>
          </li>
        ) : null}
      </ol>
    </nav>
  );
}
