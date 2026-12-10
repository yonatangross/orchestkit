"use client";

import { useEffect, useState } from "react";
import type {
  ChangelogEntry,
  ReleaseBreaking,
  ReleaseMetric,
  ReleaseViz,
} from "@/lib/generated/changelog-data";
import {
  IMPACT_ORDER,
  RELEASE_IMPACT,
  groupByImpact,
  releaseKind,
  type ImpactRow,
} from "@/lib/changelog-format";

/** Splits a string on backticks so a command renders as code. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, i) =>
        i % 2 ? (
          <code key={i} className="rounded bg-fd-muted px-1 text-[12px]">{part}</code>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

const PR_URL = "https://github.com/yonatangross/orchestkit/pull/";
const MUTED = "var(--color-fd-muted-foreground)";
const PRIMARY = "var(--color-fd-primary)";

/** One reviewed release: summary, hero, breaking, flow, bars, then entries by impact. */
export function ReleaseNotesView({ entry }: { entry: ChangelogEntry }) {
  const notes = entry.notes;
  if (!notes) return null;
  const kind = releaseKind(entry.version);
  const groups = groupByImpact(entry);
  const hooks = notes.counts?.metrics.find((m) => m.key === "hooks");
  const breaking = notes.breaking ?? [];
  return (
    <div className="space-y-6">
      {kind === "major" && hooks && hooks.before != null && hooks.after != null ? (
        <HookCutHero from={hooks.before} to={hooks.after} label={notes.counts?.beforeLabel ?? ""} />
      ) : null}
      {notes.summary?.length ? (
        <ul className="space-y-1 text-[14px] leading-[1.6]" data-changelog-summary>
          {notes.summary.map((s) => (
            <li key={s.label}>
              <b className="text-fd-primary">{s.label}: </b>
              {s.text}
            </li>
          ))}
        </ul>
      ) : null}
      {breaking.map((b) => (
        <BreakingCallout key={b.what} item={b} />
      ))}
      {breaking.map((b) => (b.flow ? <UpgradeFlow key={`f-${b.what}`} flow={b.flow} /> : null))}
      {notes.counts ? (
        <BeforeAfterBars
          metrics={notes.counts.metrics}
          beforeLabel={notes.counts.beforeLabel}
          afterLabel={notes.counts.afterLabel}
          source={notes.counts.source}
        />
      ) : null}
      {IMPACT_ORDER.map((impact) => {
        const rows = groups[impact];
        return rows.length ? <ImpactTier key={impact} impact={impact} rows={rows} /> : null;
      })}
    </div>
  );
}

/* V1: one square per hook command. The cut leaves faint outlines. */
function HookCutHero({ from, to, label }: { from: number; to: number; label: string }) {
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setCut(true), 600);
    return () => clearTimeout(t);
  }, []);
  const cols = 17;
  const cell = 18;
  const gap = 4;
  const rows = Math.ceil(from / cols);
  const W = cols * (cell + gap) + 8;
  const H = rows * (cell + gap) + 8;
  return (
    <figure data-changelog-hero>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <span className="font-mono text-5xl font-bold leading-none text-fd-muted-foreground">{from}</span>
        <span aria-hidden="true">→</span>
        <span className="font-mono text-5xl font-bold leading-none text-fd-primary">{to}</span>
        <span className="text-[13px] text-fd-muted-foreground">registered hooks (hooks.json commands)</span>
        <button
          type="button"
          onClick={() => {
            setCut(false);
            setTimeout(() => setCut(true), 350);
          }}
          className="rounded-md border border-fd-border px-3 py-1 text-[12px] hover:text-fd-primary"
        >
          Replay
        </button>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby="hero-title hero-desc"
        className="mt-3 w-full max-w-[520px]"
      >
        <title id="hero-title">{`${from} hooks reduced to ${to}`}</title>
        <desc id="hero-desc">{`A grid of ${from} squares. ${from - to} fade to outlines and ${to} stay in the primary color.`}</desc>
        {Array.from({ length: from }, (_, i) => {
          const kept = i < to;
          const delay = ((i % cols) + Math.floor(i / cols)) * 35;
          return (
            <rect
              key={i}
              x={4 + (i % cols) * (cell + gap)}
              y={4 + Math.floor(i / cols) * (cell + gap)}
              width={cell}
              height={cell}
              rx={3}
              fill={kept ? PRIMARY : MUTED}
              opacity={kept ? 1 : cut ? 0.14 : 0.45}
              style={{
                transformBox: "fill-box",
                transformOrigin: "center",
                transform: !kept && cut ? "scale(.5)" : "scale(1)",
                transition: `transform .5s ease ${delay}ms, opacity .5s ease ${delay}ms`,
              }}
              className="motion-reduce:transition-none"
            />
          );
        })}
      </svg>
      <figcaption className="mt-2 text-[12px] text-fd-muted-foreground">
        Each square is one registered hook command at {label}. Gold squares are the {to} left; the faint ones are the{" "}
        {from - to} removed. Read from hooks.json at both tags.
      </figcaption>
    </figure>
  );
}

/* B: the breaking call-out. */
function BreakingCallout({ item }: { item: ReleaseBreaking }) {
  return (
    <div
      role="note"
      data-changelog-breaking
      className="rounded-lg border border-fd-error p-4 text-[14px]"
      style={{ background: "color-mix(in oklch, var(--color-fd-error) 10%, transparent)" }}
    >
      <h4 className="m-0 mb-1 text-[14px] font-semibold text-fd-error">🚨 Breaking</h4>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-fd-muted-foreground">What</dt>
        <dd className="m-0"><Inline text={item.what} /></dd>
        <dt className="text-fd-muted-foreground">Do</dt>
        <dd className="m-0"><Inline text={item.do} /></dd>
        <dt className="text-fd-muted-foreground">Check</dt>
        <dd className="m-0"><Inline text={item.check} /></dd>
        {item.links.length ? (
          <>
            <dt className="text-fd-muted-foreground">Read next</dt>
            <dd className="m-0 flex flex-wrap gap-x-3">
              {item.links.map((l) => (
                <a key={l.href} href={l.href} className="text-fd-primary underline underline-offset-2">
                  {l.label}
                </a>
              ))}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/* V3: the upgrade path as four boxes. */
function UpgradeFlow({ flow }: { flow: NonNullable<ReleaseBreaking["flow"]> }) {
  const steps = [
    ["1", "Check", flow.checkCommand],
    ["2", "Update", flow.updateCommand],
    ["3", "Restart", "new session"],
    ["4", "Verify", flow.checkCommand],
  ];
  const bw = 150;
  const gap = 40;
  const W = 4 + 4 * bw + 3 * gap + 4;
  return (
    <figure data-changelog-flow>
      <svg viewBox={`0 0 ${W} 96`} role="img" aria-labelledby="flow-title" className="w-full">
        <title id="flow-title">{`Upgrade path: check version, run ${flow.updateCommand}, restart, verify version`}</title>
        {steps.map(([n, a, b], i) => {
          const x = 4 + i * (bw + gap);
          return (
            <g key={n}>
              <rect x={x} y={8} width={bw} height={64} rx={8} fill="var(--color-fd-card)" stroke={i === 1 ? PRIMARY : "var(--color-fd-border)"} strokeWidth={i === 1 ? 2 : 1} />
              <text x={x + 12} y={30} fontSize={12} fontWeight={700} fill="currentColor">{`${n}  ${a}`}</text>
              <text x={x + 12} y={54} fontSize={12} fill={MUTED}>{b}</text>
              {i < 3 ? (
                <>
                  <path d={`M${x + bw + 4} 40 H${x + bw + gap - 8}`} stroke={MUTED} strokeWidth={2} fill="none" />
                  <polygon points={`${x + bw + gap - 8},35 ${x + bw + gap - 1},40 ${x + bw + gap - 8},45`} fill={MUTED} />
                </>
              ) : null}
            </g>
          );
        })}
        <text x={4} y={92} fontSize={11} fill={MUTED}>
          {`Below ${flow.floor} at step 1 means update. ${flow.floor} or higher means skip to step 4.`}
        </text>
      </svg>
      <figcaption className="text-[12px] text-fd-muted-foreground">Four steps, one command that changes anything.</figcaption>
    </figure>
  );
}

/* V2: one 0-based scale per row so 119 does not flatten 7. */
function BeforeAfterBars({ metrics, beforeLabel, afterLabel, source }: { metrics: ReleaseMetric[]; beforeLabel: string; afterLabel: string; source: string }) {
  const W = 740;
  const rowH = 52;
  const x0 = 190;
  const span = 380;
  const H = metrics.length * rowH + 36;
  return (
    <figure data-changelog-bars>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby="bars-title" className="w-full">
        <title id="bars-title">{`Before and after at ${beforeLabel} and ${afterLabel}, one scale per row`}</title>
        <rect x={x0} y={6} width={12} height={12} rx={3} fill={MUTED} opacity={0.55} />
        <text x={x0 + 18} y={16} fontSize={11} fill="currentColor">{beforeLabel}</text>
        <rect x={x0 + 100} y={6} width={12} height={12} rx={3} fill={PRIMARY} />
        <text x={x0 + 118} y={16} fontSize={11} fill="currentColor">{afterLabel}</text>
        {metrics.map((m, i) => {
          const y = 34 + i * rowH;
          if (m.before == null || m.after == null) {
            return (
              <g key={m.key}>
                <text x={0} y={y + 22} fontSize={12} fill="currentColor">{m.label}</text>
                <rect x={x0} y={y + 8} width={span / 2} height={14} rx={3} fill="none" stroke={MUTED} strokeDasharray="4 3" />
                <text x={x0 + span / 2 + 8} y={y + 19} fontSize={11} fill={MUTED}>? not measured</text>
              </g>
            );
          }
          const sc = (v: number) => Math.max(3, Math.round((v / m.before!) * span));
          const d = m.after - m.before;
          const sign = d < 0 ? "−" : "+";
          return (
            <g key={m.key}>
              <text x={0} y={y + 22} fontSize={12} fill="currentColor">{m.label}</text>
              <rect x={x0} y={y + 4} width={sc(m.before)} height={14} rx={3} fill={MUTED} opacity={0.55} />
              <text x={x0 + sc(m.before) + 8} y={y + 15} fontSize={11} fill="currentColor">{m.before}</text>
              <rect x={x0} y={y + 22} width={sc(m.after)} height={14} rx={3} fill={PRIMARY} />
              <text x={x0 + sc(m.after) + 8} y={y + 33} fontSize={11} fontWeight={700} fill="currentColor">{m.after}</text>
              <text x={W - 4} y={y + 26} fontSize={13} fontWeight={700} textAnchor="end" fill="currentColor">
                {`${sign}${Math.abs(d)} (${sign}${Math.abs(Math.round((d / m.before) * 100))}%)`}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="text-[12px] text-fd-muted-foreground">
        One scale per row (each row starts at 0), so a large bar does not flatten a small one. Values are printed, so color is not the only signal. Source: {source}.
      </figcaption>
      <details className="mt-2 text-[12px]">
        <summary className="cursor-pointer text-fd-muted-foreground">Show as table</summary>
        <table className="mt-2 w-full border-collapse text-left">
          <thead>
            <tr>
              {["Metric", beforeLabel, afterLabel, "Status"].map((h) => (
                <th key={h} className="border-b border-fd-border px-2 py-1">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map((m) => (
              <tr key={m.key}>
                <td className="border-b border-fd-border px-2 py-1">{m.label}</td>
                <td className="border-b border-fd-border px-2 py-1">{m.before ?? "?"}</td>
                <td className="border-b border-fd-border px-2 py-1">{m.after ?? "?"}</td>
                <td className="border-b border-fd-border px-2 py-1">{m.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function PrLink({ pr }: { pr: string | null }) {
  if (!pr) return null;
  return (
    <a href={`${PR_URL}${pr}`} target="_blank" rel="noopener noreferrer" className="ml-1.5 font-mono text-[11px] font-normal text-fd-muted-foreground no-underline hover:underline">
      #{pr}
    </a>
  );
}

/* Impact tier: emoji, word and count in the heading; "hood" is collapsed, titles only. */
function ImpactTier({ impact, rows }: { impact: keyof typeof RELEASE_IMPACT; rows: ImpactRow[] }) {
  const meta = RELEASE_IMPACT[impact];
  return (
    <div data-changelog-tier={impact}>
      <h3 className="mb-2 flex items-center gap-2 border-b border-fd-border pb-1 text-[12px] font-semibold uppercase tracking-wide" style={{ color: meta.swatch }}>
        <span aria-hidden="true">{meta.emoji}</span>
        {meta.label} ({rows.length})
      </h3>
      {impact === "hood" ? (
        <details>
          <summary className="cursor-pointer py-1 text-[13px] text-fd-muted-foreground">Show {rows.length} items</summary>
          <ul className="m-0 mt-2 list-none space-y-1 p-0 text-[13px] text-fd-muted-foreground">
            {rows.map((r, i) => (
              <li key={r.pr ?? i} className="flex justify-between gap-4">
                <span>{r.title}</span>
                <PrLink pr={r.pr} />
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <ul className="m-0 list-none p-0">
          {rows.map((r, i) => (
            <li key={r.pr ?? i} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-b border-fd-border py-3 last:border-b-0">
              <p className="m-0 text-[14px] font-semibold">
                <span aria-hidden="true">{meta.emoji} </span>
                {r.title}
                <PrLink pr={r.pr} />
              </p>
              {r.note?.note ? <p className="col-start-1 m-0 text-[13px] leading-[1.55]"><Inline text={r.note.note} /></p> : null}
              {r.note?.do ? (
                <p className="col-start-1 m-0 text-[13px] leading-[1.55]">
                  <b className="text-fd-primary">Do: </b>
                  <Inline text={r.note.do} />
                </p>
              ) : null}
              {r.note?.viz ? <div className="col-start-2 row-span-3 row-start-1 self-center"><EntryViz viz={r.note.viz} /></div> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* V5: a small drawn mark, only where there is something to draw. */
function EntryViz({ viz }: { viz: ReleaseViz }) {
  if (viz.kind === "chips") {
    return (
      <div className="flex flex-wrap justify-end gap-1">
        {viz.items.map((c) => (
          <span key={c} className="rounded-full border border-fd-error px-2 text-[11px] text-fd-error">{c}</span>
        ))}
      </div>
    );
  }
  if (viz.kind === "path") {
    const label = "project dir moves from the subfolder up to the project root";
    return (
      <svg width={140} height={44} viewBox="0 0 140 44" role="img" aria-label={label}>
        <title>{label}</title>
        <rect x={4} y={4} width={50} height={14} rx={3} fill="var(--color-fd-muted)" stroke="var(--color-fd-border)" />
        <text x={8} y={14} fontSize={9} fill="currentColor">root</text>
        <rect x={24} y={26} width={70} height={14} rx={3} fill="var(--color-fd-muted)" stroke="var(--color-fd-border)" />
        <text x={28} y={36} fontSize={9} fill="currentColor">src/skills</text>
        <path d="M100 33 H118 V11 H62" fill="none" stroke={PRIMARY} strokeWidth={2} />
        <polygon points="62,7 54,11 62,15" fill={PRIMARY} />
      </svg>
    );
  }
  const max = Math.max(viz.from, viz.to, 1);
  const bw = (x: number) => Math.max(2, Math.round((x / max) * 90));
  const label = `${viz.unit}: ${viz.from} before, ${viz.to} after`;
  return (
    <svg width={180} height={44} viewBox="0 0 180 44" role="img" aria-label={label}>
      <title>{label}</title>
      <text x={0} y={16} fontSize={10} fill={MUTED}>before</text>
      <rect x={42} y={6} width={bw(viz.from)} height={12} rx={3} fill={MUTED} opacity={0.55} />
      <text x={42 + bw(viz.from) + 4} y={16} fontSize={10} fill="currentColor">{viz.from}</text>
      <text x={0} y={36} fontSize={10} fill={MUTED}>after</text>
      <rect x={42} y={26} width={bw(viz.to)} height={12} rx={3} fill={PRIMARY} />
      <text x={42 + bw(viz.to) + 4} y={36} fontSize={10} fill="currentColor">{viz.to}</text>
    </svg>
  );
}
