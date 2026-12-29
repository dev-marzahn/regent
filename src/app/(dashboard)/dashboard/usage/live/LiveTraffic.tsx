// Usage page ("live traffic"): the requests themselves are the page. The feed
// freezes while you inspect it (hover, Pause, or an open request) and queues
// new requests behind an "N new" bar, so rows never move under the cursor.
// Period totals, trend and top models sit in the side column.
"use client";

import Link from "next/link";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Button,
  EmptyState,
  Eyebrow,
  FilterChip,
  FilterRow,
  Icon,
  Kbd,
  LiveHighlight,
  Panel,
  Segmented,
  StatGrid,
  StatusDot,
  Tag,
  TopBarContent,
} from "@/ui";
import { cn } from "@/ui/cn";
import { InlineGap } from "../../InlineGap";
import { LoadFailed } from "../../LoadFailed";
import { useRightToLeft } from "../../useRightToLeft";
import { AreaChart, Figure, Spark, type Metric } from "./shared";
import { RequestDrawer, type Step } from "./RequestDrawer";
import {
  NO_SCOPE,
  PERIODS,
  cacheRate,
  fmtCompact,
  fmtCost,
  isFailed,
  timeAgo,
  useNow,
  useUsage,
  type FeedItem,
  type Period,
  type Scope,
  type Usage,
} from "./useUsage";

type FeedFilter = "all" | "errors";

const LIST_COLUMNS =
  "grid-cols-[var(--space-14)_minmax(0,1fr)_7.75rem_4rem_5rem_3.75rem_4rem] lg:grid-cols-[var(--space-14)_minmax(0,1fr)_6.5rem_4rem_5rem_3.5rem_4rem]";

export function LiveTraffic() {
  const [period, setPeriod] = useState<Period>("today");
  const [scope, setScope] = useState<Scope>(NO_SCOPE);
  const { data, dataScope, loadOlder, hasMore, loading, failed, reconnect } = useUsage(
    period,
    scope,
  );
  const [filter, setFilter] = useState<FeedFilter>("all");
  if (failed)
    return (
      <div className="space-y-4">
        <Segmented<Period>
          label="Period"
          value={period}
          onChange={setPeriod}
          options={PERIODS}
          className="max-w-sm"
        />
        <ScopeChips scope={scope} keys={data?.byKey ?? []} onChange={setScope} />
        <LoadFailed title="Couldn't load usage" loading={loading} onRetry={reconnect} />
      </div>
    );
  if (!data) return <p className="text-body-medium text-text-muted">Loading usage…</p>;
  return (
    <Feed
      u={data}
      dataScope={dataScope}
      period={period}
      setPeriod={setPeriod}
      scope={scope}
      setScope={setScope}
      filter={filter}
      setFilter={setFilter}
      loadOlder={loadOlder}
      hasMore={hasMore}
    />
  );
}

function useArrivals(shown: readonly FeedItem[], scopeKey: string): ReadonlySet<string> {
  const [state, setState] = useState(() => ({
    key: scopeKey,
    ids: new Set(shown.map((r) => r.id)),
    arrived: new Set<string>(),
  }));
  if (state.key !== scopeKey) {
    setState({ key: scopeKey, ids: new Set(shown.map((r) => r.id)), arrived: new Set() });
    return new Set();
  }
  const nextIds = new Set(shown.map((r) => r.id));
  const changed = nextIds.size !== state.ids.size || shown.some((r) => !state.ids.has(r.id));
  if (changed) {
    const headEnd = state.ids.size === 0 ? 0 : shown.findIndex((r) => state.ids.has(r.id));
    const head = headEnd < 0 ? shown : shown.slice(0, headEnd);
    setState({
      key: scopeKey,
      ids: nextIds,
      arrived: new Set(head.map((r) => r.id)),
    });
  }
  return state.arrived;
}

function scrollDownTo(row: HTMLElement, table: HTMLElement) {
  const sideways = table.scrollLeft;
  row.scrollIntoView({ block: "nearest" });
  table.scrollLeft = sideways;
}

function Feed({
  u,
  dataScope,
  period,
  setPeriod,
  scope,
  setScope,
  filter,
  setFilter,
  loadOlder,
  hasMore,
}: {
  u: Usage;
  dataScope: string;
  period: Period;
  setPeriod: (p: Period) => void;
  scope: Scope;
  setScope: (s: Scope) => void;
  filter: FeedFilter;
  setFilter: (f: FeedFilter) => void;
  loadOlder: () => Promise<void>;
  hasMore: boolean;
}) {
  const now = useNow();
  const [metric, setMetric] = useState<Metric>("requests");
  const [manualPause, setManualPause] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<FeedItem[] | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const logged = u.logging;
  const live = u.feed;

  const paused = manualPause || hovering || selectedId != null;
  // Snapshot the list the moment something pauses it; while paused, render the snapshot.
  const freeze = () => {
    if (!paused) setFrozen(live);
  };

  const liveById = useMemo(() => new Map(live.map((r) => [r.id, r])), [live]);
  const base = paused && frozen ? frozen.map((r) => liveById.get(r.id) ?? r) : live;
  const shown = filter === "errors" ? base.filter((r) => isFailed(r.status)) : base;
  const arrived = useArrivals(shown, `${dataScope}:${filter}`);
  const frozenIds = useMemo(() => new Set((frozen ?? []).map((r) => r.id)), [frozen]);
  const newCount = paused && frozen ? live.filter((r) => !frozenIds.has(r.id)).length : 0;
  const selectedIndex = shown.findIndex((r) => r.id === selectedId);
  const selected = selectedIndex >= 0 ? shown[selectedIndex] : null;

  const feedRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const rows = () => [
    ...(feedRef.current?.querySelectorAll<HTMLButtonElement>("button[data-req]") ?? []),
  ];
  const rowOf = (id: string | null) => rows().find((row) => row.dataset.req === id);

  const step = (dir: Step) => {
    const next = shown[selectedIndex + dir];
    if (!next) return;
    setSelectedId(next.id);
    const row = rowOf(next.id);
    if (row && tableRef.current) scrollDownTo(row, tableRef.current);
  };
  const toggleRequest = (id: string) => {
    freeze();
    setSelectedId(id === selectedId ? null : id);
    if (id !== selectedId) surfaceRef.current?.focus();
  };
  const findReturnRow = () => {
    const last = rowOf(selectedId);
    return last && !last.disabled ? last : (rows().find((row) => !row.disabled) ?? null);
  };
  const showOnly = (next: FeedFilter) => {
    setFilter(next);
    if (next === "errors" && selected && !isFailed(selected.status)) setSelectedId(null);
  };

  const resume = () => {
    setManualPause(false);
    setHovering(false);
    setSelectedId(null);
    setFrozen(null);
  };
  const changeScope = (next: Scope) => {
    resume();
    setScope(next);
  };

  const inFlight = u.active.reduce((a, x) => a + x.count, 0);
  const hasInFlight = inFlight > 0;
  const rpm = u.perMinute.length ? u.perMinute[u.perMinute.length - 1] : 0;
  const latency = useMemo(() => {
    const med = (xs: number[]) => {
      if (!xs.length) return null;
      const a = [...xs].sort((x, y) => x - y);
      return a[Math.floor(a.length / 2)];
    };
    const ok = live.filter((r) => !isFailed(r.status));
    const ttft = med(ok.map((r) => r.ttft).filter((v): v is number => v != null));
    const total = med(ok.map((r) => r.total).filter((v): v is number => v != null));
    const errors = live.filter((r) => isFailed(r.status)).length;
    const sec = (ms: number | null, d: number) => (ms == null ? "—" : `${(ms / 1000).toFixed(d)}s`);
    return {
      ttft: sec(ttft, 2),
      total: sec(total, 1),
      errors,
      errorPct: live.length ? `${Math.round((errors / live.length) * 100)}%` : "—",
    };
  }, [live]);
  const [panelRoom, setPanelRoom] = useState(0);
  const rightToLeft = useRightToLeft();
  const drawerOpen = !!selected;
  useLayoutEffect(() => {
    const measure = () => {
      const feed = feedRef.current;
      const panel = surfaceRef.current;
      if (!drawerOpen || !feed || !panel) return setPanelRoom(0);
      const { left, right } = feed.getBoundingClientRect();
      const covered = rightToLeft
        ? panel.offsetLeft + panel.offsetWidth - left
        : right - panel.offsetLeft;
      setPanelRoom(Math.max(0, Math.ceil(covered + 16)));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [drawerOpen, rightToLeft]);
  const roomStyle: CSSProperties & Record<"--panel-room", string> = {
    "--panel-room": `${panelRoom}px`,
  };
  const hasCredits = u.totals.credits > 0 || u.chart.some((p) => p.credits > 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <TopBarContent>
        <span className="flex items-center gap-2 whitespace-nowrap text-body-medium text-text-muted">
          <StatusDot status={hasInFlight ? "pending" : "none"} />
          <span className={hasInFlight ? "text-accent-text" : undefined}>
            <StripFigure
              className={cn("inline-block min-w-[1ch]", hasInFlight && "text-accent-text")}
            >
              {inFlight}
            </StripFigure>{" "}
            in flight
          </span>
          <span className="text-text-subtle">·</span>
          <span>
            <StripFigure>{rpm}</StripFigure>
            <InlineGap />
            req/min
          </span>
          <span className="text-text-subtle">·</span>
          <span title="Median time to first token over the live window">
            TTFT <StripFigure>{latency.ttft}</StripFigure>
          </span>
          <span className="text-text-subtle">·</span>
          <span title="Median total request time over the live window">
            total <StripFigure>{latency.total}</StripFigure>
          </span>
          <span className="text-text-subtle">·</span>
          <span
            title="Failed requests in the live window"
            className={latency.errors > 0 ? "text-danger-text" : undefined}
          >
            <StripFigure className={latency.errors > 0 ? "text-danger-text" : undefined}>
              {latency.errorPct}
            </StripFigure>{" "}
            errors
          </span>
        </span>
      </TopBarContent>

      <div ref={feedRef} className="min-w-0 space-y-4 lg:pe-(--panel-room)" style={roomStyle}>
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between md:gap-4">
          <div>
            <h1 className="text-headline-large">Live traffic</h1>
            <p className="mt-1 text-body-large text-text-muted">
              {scope.model ? (
                <>
                  Requests to <span className="break-all font-mono text-text">{scope.model}</span>.
                </>
              ) : (
                "Every request through the gateway."
              )}{" "}
              Click one to inspect it.
              {scope.key && " This list isn't narrowed by key."}
            </p>
          </div>
          <Segmented<FeedFilter>
            label="Show requests"
            value={filter}
            onChange={showOnly}
            options={[
              { value: "all", label: "All" },
              { value: "errors", label: "Errors" },
            ]}
            className="w-full md:w-40"
          />
        </div>

        {/* Fixed slots: in-flight requests come and go without resizing anything. */}
        <InFlight active={u.active} />

        <Panel
          className="overflow-hidden"
          // Only a real mouse holds the list; touch "hover" is an emulated tap side effect.
          onPointerEnter={(e) => {
            if (e.pointerType !== "mouse") return;
            if (leaveTimer.current) clearTimeout(leaveTimer.current);
            freeze();
            setHovering(true);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== "mouse") return;
            leaveTimer.current = setTimeout(() => setHovering(false), 500);
          }}
        >
          {/* Status bar: always the same height, so pausing never shifts rows. */}
          <div
            className={cn(
              "flex h-10 items-center gap-3 max-lg:h-12 border-b border-border px-4 text-body-medium",
              paused ? "bg-surface-2" : "bg-surface",
            )}
          >
            {paused ? (
              <>
                <Icon name="pause" size={16} className="text-text-muted" />
                <span className="min-w-0 truncate text-text-muted">
                  Paused
                  {selectedId
                    ? " while a request is open"
                    : hovering && !manualPause
                      ? " while you look"
                      : ""}
                </span>
                {newCount > 0 && (
                  <Tag tone="accent" className="tabular-nums">
                    {newCount} new
                  </Tag>
                )}
                <Button variant="ghost" className="ms-auto" icon="play_arrow" onClick={resume}>
                  {newCount > 0 ? "Show new" : "Resume"}
                </Button>
              </>
            ) : (
              <>
                <StatusDot status="ok" />
                <span className="text-text-muted">Live</span>
                <span className="hidden min-w-0 gap-1 text-text-subtle [@media(hover:hover)]:flex">
                  · <span className="truncate">hover the list to hold it still</span>
                </span>
                <Button
                  variant="ghost"
                  className="ms-auto"
                  icon="pause"
                  onClick={() => {
                    freeze();
                    setManualPause(true);
                  }}
                >
                  Pause
                </Button>
              </>
            )}
          </div>

          {/* Below md rows stack; from md up the table scrolls sideways rather than squeezing columns. */}
          <div ref={tableRef} className="md:overflow-x-auto md:overscroll-x-contain">
            <div className="md:box-content md:min-w-[640px] md:max-lg:pe-(--panel-room)">
              <div
                className={cn(
                  "hidden gap-3 border-b border-border px-4 py-2 text-label-small text-text-muted md:grid",
                  LIST_COLUMNS,
                )}
              >
                <span />
                <span>Model</span>
                <span className="text-end">
                  <bdi dir="ltr">
                    <bdi>In</bdi> → <bdi>out</bdi>
                  </bdi>
                </span>
                <span className="text-end">Cached</span>
                <span className="text-end">{hasCredits ? "Cost / cr" : "Cost"}</span>
                <span className="text-end">Time</span>
                <span className="text-end">When</span>
              </div>

              {shown.length ? (
                shown.map((r) => (
                  <FeedRow
                    key={r.id}
                    r={r}
                    now={now}
                    active={r.id === selectedId}
                    arrived={arrived.has(r.id)}
                    onClick={r.logged || r.traceId ? () => toggleRequest(r.id) : undefined}
                  />
                ))
              ) : (
                <NoRequests
                  errorsOnly={filter === "errors"}
                  model={u.feedModel}
                  onShowAll={() => setFilter("all")}
                  onClearModel={() => changeScope({ ...scope, model: null })}
                />
              )}
            </div>
          </div>

          {logged && hasMore && <LoadOlder onLoad={loadOlder} />}

          {!logged && live.length > 0 && (
            <p className="border-t border-border px-4 py-3 text-body-medium text-text-muted">
              Turn on request logging in{" "}
              <Link
                href="/dashboard/profile#request-logging"
                className="text-accent-text underline underline-offset-2"
              >
                Settings
              </Link>{" "}
              to capture request bodies and see credits, cost and latency per request.
            </p>
          )}
        </Panel>
      </div>

      <aside
        className={cn(
          "min-w-0 space-y-4 lg:sticky lg:top-0 lg:self-start",
          selected && "lg:invisible",
        )}
      >
        <Segmented<Period> label="Period" value={period} onChange={setPeriod} options={PERIODS} />
        <ScopeChips scope={scope} keys={u.byKey} onChange={changeScope} />
        <StatGrid
          className="sm:grid-cols-2"
          items={[
            {
              label: "Requests",
              value: u.totals.requests >= 1e6 ? fmtCompact(u.totals.requests) : u.totals.requests,
            },
            {
              label: "Est. cost",
              value: fmtCost(u.totals.cost),
              sub: u.totals.requests
                ? `${fmtCost(u.totals.cost / u.totals.requests)} / req`
                : undefined,
            },
            { label: "Input", value: fmtCompact(u.totals.promptTokens), sub: "tokens" },
            {
              label: "Cached",
              value: fmtCompact(u.totals.cachedTokens),
              sub: `${cacheRate(u.totals)}% of input`,
            },
            { label: "Output", value: fmtCompact(u.totals.completionTokens), sub: "tokens" },
            {
              label: "Credits",
              value: u.totals.credits ? u.totals.credits.toFixed(1) : "—",
              sub: u.totals.credits ? "credit-billed" : "none used",
            },
          ]}
        />
        <Panel className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <Eyebrow>Requests / min</Eyebrow>
            <span className="text-body-small text-text-subtle">last 10 min</span>
          </div>
          <Spark values={u.perMinute.length ? u.perMinute : [0]} className="h-14" />
        </Panel>
        <Panel className="p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <Eyebrow>Trend</Eyebrow>
            <Segmented<Metric>
              label="Trend"
              value={metric}
              onChange={setMetric}
              options={[
                { value: "requests", label: "Req" },
                { value: "tokens", label: "Tok" },
                { value: "cost", label: "$" },
                ...(hasCredits ? [{ value: "credits" as const, label: "Cr" }] : []),
              ]}
              className={hasCredits ? "w-44 max-lg:w-52" : "w-36 max-lg:w-44"}
            />
          </div>
          <AreaChart points={u.chart} metric={metric as Metric} height={90} />
        </Panel>
        <ByModel
          rows={u.byModel}
          selected={scope.model}
          onSelect={(model) => changeScope({ ...scope, model })}
        />
        {u.byKey.length > 0 && (
          <ByKey
            rows={u.byKey}
            selected={scope.key}
            onSelect={(key) => changeScope({ ...scope, key })}
          />
        )}
        <p className="flex items-center gap-1.5 text-body-small text-text-subtle">
          <Kbd>j</Kbd>
          <Kbd>k</Kbd> step through requests once one is open
        </p>
      </aside>

      {selected && (
        <RequestDrawer
          item={selected}
          surfaceRef={surfaceRef}
          findReturnTarget={findReturnRow}
          onClose={() => setSelectedId(null)}
          onStep={step}
          position={`${selectedIndex + 1} / ${shown.length}`}
        />
      )}
    </div>
  );
}

function StripFigure({ children, className }: { children: ReactNode; className?: string }) {
  return <b className={cn("text-label-large tabular-nums text-text", className)}>{children}</b>;
}

function NoRequests({
  errorsOnly,
  model,
  onShowAll,
  onClearModel,
}: {
  errorsOnly: boolean;
  model: string | null;
  onShowAll: () => void;
  onClearModel: () => void;
}) {
  if (!errorsOnly && !model)
    return (
      <EmptyState variant="empty" icon="sensors" title="No requests yet">
        Requests appear here as they come through the gateway.
      </EmptyState>
    );
  const modelName = model && <span className="break-all font-mono text-text">{model}</span>;
  return (
    <EmptyState
      variant="filtered"
      title={errorsOnly ? "No failed requests" : "No logged requests to this model"}
      action={
        <Button variant="tonal" onClick={errorsOnly ? onShowAll : onClearModel}>
          Clear filter
        </Button>
      }
    >
      {!errorsOnly ? (
        <>Showing {modelName} only.</>
      ) : modelName ? (
        <>Showing errors for {modelName}.</>
      ) : (
        "Showing errors only."
      )}
    </EmptyState>
  );
}

const SLOTS = 3;

function InFlight({ active }: { active: Usage["active"] }) {
  const [expanded, setExpanded] = useState(false);
  const extra = active.length - SLOTS;
  const rows = expanded ? active : active.slice(0, SLOTS);
  const slots = Math.max(SLOTS, rows.length);
  return (
    <Panel className="overflow-hidden border-accent-ring">
      <div className="flex h-12 items-center gap-2 bg-accent-soft px-4 text-label-medium text-accent-text">
        <StatusDot status={active.length ? "pending" : "none"} /> In flight
        <span className="tabular-nums opacity-70">{active.length}</span>
        {(extra > 0 || expanded) && (
          <Button variant="ghost" onClick={() => setExpanded(!expanded)} className="ms-auto">
            {expanded ? "Show less" : `+${extra} more`}
          </Button>
        )}
      </div>
      {Array.from({ length: slots }, (_, i) => {
        const a = rows[i];
        return (
          <div
            key={i}
            className="flex h-9 items-center gap-3 border-t border-border px-4 text-body-medium"
          >
            {a ? (
              <>
                <StatusDot status="pending" />
                <span className="truncate font-mono">{a.model}</span>
                <span className="shrink-0 grow basis-16 truncate text-text-muted">
                  {a.providerName || a.provider}
                  {a.account ? ` · ${a.account}` : ""}
                </span>
                <Tag tone="accent" className="ms-auto shrink-0">
                  streaming
                </Tag>
              </>
            ) : (
              i === 0 && <span className="text-text-subtle">Nothing streaming right now.</span>
            )}
          </div>
        );
      })}
    </Panel>
  );
}

const feedVersion = (r: FeedItem) =>
  `${r.status}:${r.model}:${r.providerName ?? r.provider}:${r.inTokens}:${r.outTokens}:${r.cachedTokens}:${r.credits}:${r.cost}:${r.total ?? ""}`;

function FeedRow({
  r,
  now,
  active,
  arrived,
  onClick,
}: {
  r: FeedItem;
  now: number;
  active: boolean;
  arrived: boolean;
  onClick?: () => void;
}) {
  const failed = isFailed(r.status);
  return (
    <button
      type="button"
      data-req={r.id}
      aria-current={active || undefined}
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        "relative isolate block w-full border-b border-border px-4 text-start last:border-0",
        onClick &&
          "ui-control [--ui-outline-inset:var(--space-6)] [--ui-outline-radius:var(--radius-small)]",
        active && "ui-no-state-layer bg-accent-soft ring-1 ring-inset ring-accent-ring",
      )}
    >
      <LiveHighlight value={feedVersion(r)} flashOnMount={arrived} />
      <MobileFeedRow r={r} now={now} failed={failed} />
      <span className={cn("hidden h-12 items-center gap-3 text-body-medium md:grid", LIST_COLUMNS)}>
        <StatusDot status={failed ? "error" : "ok"} />
        <span className="min-w-0">
          <span className="block truncate font-mono">{r.model}</span>
          <span className="block truncate text-body-small text-text-muted">
            {r.providerName || r.provider}
          </span>
        </span>
        <Figure className="text-text-muted">
          {fmtCompact(r.inTokens)} <span className="text-text-subtle">→</span>{" "}
          {fmtCompact(r.outTokens)}
        </Figure>
        <Figure className="text-text-muted">
          {r.cachedTokens ? (
            fmtCompact(r.cachedTokens)
          ) : (
            <span className="text-text-subtle">—</span>
          )}
        </Figure>
        <Figure>
          {failed ? (
            <Tag tone="danger" mono>
              ERR
            </Tag>
          ) : r.credits ? (
            <span>{r.credits.toFixed(2)} cr</span>
          ) : r.cost ? (
            fmtCost(r.cost)
          ) : (
            <span className="text-text-subtle">—</span>
          )}
        </Figure>
        <Figure className="text-text-muted">
          {r.total != null ? `${(r.total / 1000).toFixed(1)}s` : "—"}
        </Figure>
        <Figure className="text-label-small text-text-subtle">{timeAgo(r.timestamp, now)}</Figure>
      </span>
    </button>
  );
}

function MobileFeedRow({ r, now, failed }: { r: FeedItem; now: number; failed: boolean }) {
  return (
    <span className="flex items-start gap-3 py-2.5 text-body-medium md:hidden">
      <StatusDot status={failed ? "error" : "ok"} className="h-[1lh]" />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-mono">{r.model}</span>
          <span className="shrink-0 text-label-small tabular-nums text-text-subtle">
            {timeAgo(r.timestamp, now)}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-body-small text-text-muted">
            {r.providerName || r.provider}
          </span>
          <span className="shrink-0 tabular-nums">
            {failed ? (
              <Tag tone="danger" mono>
                ERR
              </Tag>
            ) : r.credits ? (
              `${r.credits.toFixed(2)} cr`
            ) : r.cost ? (
              <bdi dir="ltr">{fmtCost(r.cost)}</bdi>
            ) : (
              <span className="text-text-subtle">—</span>
            )}
          </span>
        </span>
        <span className="flex flex-wrap gap-x-3 whitespace-nowrap text-body-small tabular-nums text-text-muted">
          <span dir="ltr">
            {fmtCompact(r.inTokens)} <span className="text-text-subtle">→</span>{" "}
            {fmtCompact(r.outTokens)}
          </span>
          {r.cachedTokens ? <span>{fmtCompact(r.cachedTokens)} cached</span> : null}
          <span>{r.total != null ? `${(r.total / 1000).toFixed(1)}s` : "—"}</span>
        </span>
      </span>
    </span>
  );
}

const signedCost = (n: number) => (n < 0 ? `−${fmtCost(-n)}` : fmtCost(n));

function ScopeChips({
  scope,
  keys,
  onChange,
}: {
  scope: Scope;
  keys: Usage["byKey"];
  onChange: (s: Scope) => void;
}) {
  if (!scope.model && !scope.key) return null;
  const keyName = keys.find((k) => k.key === scope.key)?.name ?? "Selected key";
  return (
    <div className="flex flex-wrap items-center gap-(--space-8) max-lg:gap-y-(--space-16)">
      {scope.model && (
        <FilterChip
          label="Model"
          value={scope.model}
          mono
          onClear={() => onChange({ ...scope, model: null })}
        />
      )}
      {scope.key && (
        <FilterChip label="Key" value={keyName} onClear={() => onChange({ ...scope, key: null })} />
      )}
      {scope.model && scope.key && (
        <Button variant="ghost" onClick={() => onChange(NO_SCOPE)}>
          Clear all
        </Button>
      )}
    </div>
  );
}

const MODEL_ROWS = 8;

export function ByModel({
  rows,
  selected,
  onSelect,
}: {
  rows: Usage["byModel"];
  selected: string | null;
  onSelect: (model: string | null) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, MODEL_ROWS);
  const hasCredits = rows.some((r) => r.credits > 0);
  return (
    <Panel className="p-4">
      <Eyebrow className="mb-3">By model</Eyebrow>
      {rows.length ? (
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3 gap-y-0.5 text-body-medium">
          <span className="text-label-small text-text-subtle">Model</span>
          <span className="text-end text-label-small text-text-subtle">Req</span>
          <span className="text-end text-label-small text-text-subtle">Tokens</span>
          <span className="text-end text-label-small text-text-subtle">
            {hasCredits ? "Cost / cr" : "Cost"}
          </span>
          {shown.map((r) => (
            <FilterRow
              key={r.model}
              selected={r.model === selected}
              onToggle={() => onSelect(r.model === selected ? null : r.model)}
            >
              <span className="truncate font-mono" title={r.model}>
                {r.model}
              </span>
              <Figure>{r.requests.toLocaleString()}</Figure>
              <Figure className="text-text-muted">{fmtCompact(r.tokens)}</Figure>
              <Figure className="text-text-muted">
                {r.credits ? `${r.credits.toFixed(1)} cr` : fmtCost(r.cost)}
              </Figure>
            </FilterRow>
          ))}
        </div>
      ) : (
        <p className="text-body-medium text-text-muted">No requests in this window.</p>
      )}
      {rows.length > MODEL_ROWS && (
        <Button variant="ghost" className="mt-3" onClick={() => setAll(!all)}>
          {all ? "Show less" : `All ${rows.length} models`}
        </Button>
      )}
    </Panel>
  );
}

export function ByKey({
  rows,
  selected,
  onSelect,
}: {
  rows: Usage["byKey"];
  selected: string | null;
  onSelect: (key: string | null) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 5);
  const total = rows.reduce((t, r) => ({ cost: t.cost + r.cost, charge: t.charge + r.charge }), {
    cost: 0,
    charge: 0,
  });
  return (
    <Panel className="p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <Eyebrow>By key</Eyebrow>
        <span className="text-body-small tabular-nums text-text-subtle">
          margin <bdi dir="ltr">{signedCost(total.charge - total.cost)}</bdi>
        </span>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3 gap-y-0.5 text-body-medium">
        <span className="text-label-small text-text-subtle">Key</span>
        <span className="text-end text-label-small text-text-subtle">Charged</span>
        <span className="text-end text-label-small text-text-subtle">Cost</span>
        <span className="text-end text-label-small text-text-subtle">Margin</span>
        {shown.map((r) => {
          const margin = r.charge - r.cost;
          return (
            <FilterRow
              key={r.key}
              selected={r.key === selected}
              onToggle={() => onSelect(r.key === selected ? null : r.key)}
              title={`${r.requests.toLocaleString()} requests`}
            >
              <span className="truncate">{r.name}</span>
              <Figure>{fmtCost(r.charge)}</Figure>
              <Figure className="text-text-muted">{fmtCost(r.cost)}</Figure>
              <Figure className={margin < 0 ? "text-danger-text" : "text-text-muted"}>
                {signedCost(margin)}
              </Figure>
            </FilterRow>
          );
        })}
      </div>
      {rows.length > 5 && (
        <Button variant="ghost" className="mt-3" onClick={() => setAll(!all)}>
          {all ? "Show less" : `All ${rows.length} keys`}
        </Button>
      )}
    </Panel>
  );
}

function LoadOlder({ onLoad }: { onLoad: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="border-t border-border px-4 py-2 text-center">
      <Button
        variant="ghost"
        icon="expand_more"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onLoad();
          } finally {
            setBusy(false);
          }
        }}
      >
        Load older requests
      </Button>
    </div>
  );
}
