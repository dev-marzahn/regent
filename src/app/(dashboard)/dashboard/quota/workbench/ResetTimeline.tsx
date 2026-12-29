"use client";

import { useId, useMemo } from "react";
import { ProviderLogo, Segmented, Skeleton } from "@/ui";
import { cn } from "@/ui/cn";
import { AccountsTarget, choiceOf, leftText, markOnHover } from "./AccountsTarget";
import { LIMITS_NOT_READ } from "./parts";
import {
  barTone,
  providerName,
  someRoutingUnread,
  untilText,
  windowLabel,
  type QuotaAccount,
  type QuotaWindow,
} from "./useQuota";

export type Span = 6 | 24 | 168;
const SPANS: { value: `${Span}`; label: string }[] = [
  { value: "6", label: "6h" },
  { value: "24", label: "24h" },
  { value: "168", label: "7d" },
];
/** Markers closer than this (fraction of the strip) are stacked. */
const CLUSTER = 0.025;

interface Event {
  a: QuotaAccount;
  w: QuotaWindow;
  t: number;
  x: number;
}

export function ResetTimeline({
  accounts,
  now,
  span,
  setSpan,
  highlight,
  onHover,
  onPick,
  namesProviders = false,
  title,
  listFailed,
  loading = false,
}: {
  accounts: QuotaAccount[];
  now: number;
  span: Span;
  setSpan: (s: Span) => void;
  highlight?: string | null;
  onHover?: (id: string | null) => void;
  onPick?: (id: string) => void;
  namesProviders?: boolean;
  title: string;
  listFailed: boolean;
  loading?: boolean;
}) {
  const summaryId = useId();
  const range = span * 3600_000;
  const events = useMemo<Event[]>(
    () =>
      accounts
        .filter((a) => a.isActive)
        .flatMap((a) =>
          a.windows
            .filter((w) => w.resetAt && w.remaining != null)
            .map((w) => {
              const t = new Date(w.resetAt!).getTime();
              return { a, w, t, x: (t - now) / range };
            }),
        )
        .filter((e) => e.x > 0 && e.x <= 1)
        .sort((p, q) => p.t - q.t),
    [accounts, now, range],
  );
  const clusters = useMemo(() => {
    const out: Event[][] = [];
    for (const e of events) {
      const last = out[out.length - 1];
      if (last && e.x - last[0].x < CLUSTER) last.push(e);
      else out.push([e]);
    }
    return out;
  }, [events]);

  const ticks =
    span === 6
      ? [0, 1, 2, 3, 4, 5, 6]
      : span === 24
        ? [0, 4, 8, 12, 16, 20, 24]
        : [0, 24, 48, 72, 96, 120, 144, 168];
  const tick = (h: number) => (h === 0 ? "now" : span === 168 ? `${h / 24}d` : `${h}h`);
  const rows = Math.min(3, Math.max(1, clusters.length));
  const pos = (x: number) => `calc(20px + (100% - 40px) * ${x})`;
  const spanText = span === 168 ? "week" : `${span} hours`;
  const name = `Resets in the next ${spanText}`;
  const reading = accounts.filter((a) => a.isActive && a.loading);
  const readingResets = listFailed
    ? !events.length && reading.length > 0
    : reading.some((a) => !a.windows.length);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-xl">{title}</h2>
          <p id={summaryId} className="h-4 truncate text-xs leading-4 text-text-muted">
            {loading || readingResets ? (
              <Skeleton className="inline-block h-3 w-64 align-middle" />
            ) : events.length ? (
              <>
                {events.length} reset{events.length === 1 ? "" : "s"} in the next {spanText} · next:{" "}
                <b className="text-text">{events[0].a.label}</b>{" "}
                {windowLabel(events[0].w.name).toLowerCase()} in{" "}
                {untilText(events[0].w.resetAt, now)}
              </>
            ) : someRoutingUnread(accounts) ? (
              LIMITS_NOT_READ
            ) : (
              `Nothing resets in the next ${spanText}.`
            )}
          </p>
        </div>
        <Segmented<`${Span}`>
          label="Time span"
          value={`${span}` as `${Span}`}
          onChange={(v) => setSpan(Number(v) as Span)}
          options={SPANS}
          className="w-40"
        />
      </div>
      <AccountsTarget
        choices={events.map(({ a, w }) =>
          choiceOf(a, w, [
            ...(namesProviders ? [providerName(a.provider)] : []),
            windowLabel(w.name),
          ]),
        )}
        name={name}
        nameToOpen={(only) => `${name}: open ${only.name}`}
        describedBy={summaryId}
        now={now}
        onPick={onPick}
        className="relative rounded-2xl border border-border bg-surface px-5 pb-3 pt-2 shadow-soft [--ui-layer-inset:calc(var(--hairline)*-1)]"
        style={{ height: 48 + rows * 26 }}
      >
        {ticks.map((h) => (
          <span
            key={h}
            className="absolute bottom-3 top-2 flex -translate-x-1/2 flex-col items-center rtl:translate-x-1/2"
            style={{ insetInlineStart: pos(h / span) }}
          >
            <span className="text-[10px] tabular-nums text-text-subtle">{tick(h)}</span>
            <span className="mt-1 w-px flex-1 bg-border/70" />
          </span>
        ))}
        {clusters.map((c, i) => {
          const first = c[0];
          const worst = c.reduce((m, e) => Math.min(m, e.w.remaining ?? 100), 100);
          const ids = new Set(c.map((e) => e.a.id));
          const label = c
            .map(
              (e) =>
                `${e.a.label} · ${windowLabel(e.w.name)} · ${leftText(e.w)} · in ${untilText(e.w.resetAt, now)}`,
            )
            .join("\n");
          return (
            <span
              key={first.a.id + first.w.name}
              aria-hidden
              title={label}
              {...markOnHover(c.length === 1 ? first.a.id : null, onHover)}
              className={cn(
                "absolute grid size-6 -translate-x-1/2 place-items-center rounded-full ring-2 ring-surface transition rtl:translate-x-1/2",
                barTone(worst),
                highlight && !ids.has(highlight) && "opacity-25",
              )}
              style={{ insetInlineStart: pos(first.x), top: 30 + (i % rows) * 26 }}
            >
              <ProviderLogo
                providerId={first.a.provider}
                name={providerName(first.a.provider)}
                size={14}
              />
              {c.length > 1 && (
                <span className="absolute -end-1.5 -top-1.5 grid min-w-4 place-items-center rounded-full bg-inverse px-1 text-[9px] font-semibold text-inverse-fg">
                  {c.length}
                </span>
              )}
            </span>
          );
        })}
      </AccountsTarget>
    </section>
  );
}
