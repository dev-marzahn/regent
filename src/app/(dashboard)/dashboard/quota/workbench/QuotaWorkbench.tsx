// Quota page ("workbench"): accounts grouped by provider on the left, every
// limit visible per row. The right pane shows when limits come back (reset
// timeline) and per-provider *capacity*: for each limit type, one bar made of
// one segment per account, filled to what that account has left — "how much
// can I still send to Claude right now". Selecting a provider or an account
// narrows the same views to it.
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  MenuItem,
  NoMatches,
  Note,
  Panel,
  Popover,
  ProviderLogo,
  SearchInput,
  ListGroup,
  ListMessage,
  ListRow,
  ListSkeleton,
  Segmented,
  Skeleton,
  StatusDot,
  Tag,
  TopBarActions,
  ConfirmDialog,
  WorkbenchDetail,
  WorkbenchList,
  WorkbenchOverviewRow,
  useListKeyboard,
} from "@/ui";
import { STATUS_ORDER, type Status } from "@/ui/status";
import { cn } from "@/ui/cn";
import { InlineGap } from "../../InlineGap";
import {
  AccountActions,
  AccountStatus,
  CapacitySkeleton,
  LIMITS_NOT_READ,
  ListFailedNote,
  ResetCountdown,
  WindowBar,
  statusWord,
  type Actions,
} from "./parts";
import { ResetTimeline, type Span } from "./ResetTimeline";
import { LEGACY_LAST_VIEW_KEY, SPAN_TO_RANGE, quotaViewFromParams, type Sel } from "./viewState";
import {
  EXHAUSTED,
  LOW,
  barTone,
  pctText,
  providerName,
  shortName,
  someRoutingUnread,
  sortAccounts,
  untilText,
  useNow,
  windowLabel,
  type QuotaAccount,
  type QuotaWindow,
} from "./useQuota";

type Scope = "all" | "low" | "off";

interface Group {
  provider: string;
  accounts: QuotaAccount[];
  status: Status;
  sortStatus: Status;
}

function groupsOf(accounts: QuotaAccount[]): Group[] {
  const by = new Map<string, QuotaAccount[]>();
  for (const a of sortAccounts(accounts)) by.set(a.provider, [...(by.get(a.provider) ?? []), a]);
  return [...by.entries()]
    .map(([provider, list]) => {
      const live = list.filter((a) => a.isActive);
      const counted = live.length ? live : list;
      const status = counted.reduce<Status>(
        (s, a) => (STATUS_ORDER[a.status] < STATUS_ORDER[s] ? a.status : s),
        "none",
      );
      return { provider, accounts: list, status, sortStatus: counted[0].sortStatus };
    })
    .sort(
      (x, y) =>
        STATUS_ORDER[x.sortStatus] - STATUS_ORDER[y.sortStatus] ||
        providerName(x.provider).localeCompare(providerName(y.provider)),
    );
}

export function QuotaWorkbench({
  accounts,
  actions,
  onRefreshAll,
  listFailed,
  listing,
  onRetryList,
  loading = false,
}: {
  accounts: QuotaAccount[];
  actions: Actions;
  onRefreshAll: () => Promise<void>;
  listFailed: boolean;
  listing: boolean;
  onRetryList: () => void;
  /** No account list yet: keep the real frame, shimmer only where data goes. */
  loading?: boolean;
}) {
  const now = useNow();
  // View state lives in the URL so it can be linked and survives reloads:
  // ?provider=claude | ?account=<id>, ?range=6h|24h|7d, ?view=overview (mobile).
  // Opening the page bare (e.g. from the sidebar) shows the default overview.
  const searchParams = useSearchParams();
  const router = useRouter();
  const qs = searchParams.toString();
  const { sel, span, overview } = quotaViewFromParams(searchParams);
  const update = (edit: (p: URLSearchParams) => void) => {
    const params = new URLSearchParams(qs);
    edit(params);
    const next = params.toString();
    router.replace(next ? `/dashboard/quota?${next}` : "/dashboard/quota", { scroll: false });
  };
  const setSel = (next: Sel) => {
    // The hovered row may unmount on navigation without a mouseleave; clear it.
    setHover(null);
    update((p) => {
      p.delete("provider");
      p.delete("account");
      if (next) p.set(next.kind === "provider" ? "provider" : "account", next.id);
    });
  };
  const setSpan = (next: Span) =>
    update((p) => {
      if (next === 24) p.delete("range");
      else p.set("range", SPAN_TO_RANGE[next]);
    });
  const setOverview = (on: boolean) =>
    update((p) => {
      if (on) p.set("view", "overview");
      else p.delete("view");
    });
  useEffect(() => {
    try {
      // Drop the old "restore last view" entry so it can't come back.
      localStorage.removeItem(LEGACY_LAST_VIEW_KEY);
    } catch {
      // Storage blocked: nothing to clean up.
    }
  }, []);
  const [scope, setScope] = useState<Scope>("all");
  const [q, setQ] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [hover, setHover] = useState<string | null>(null);

  const query = q.trim();
  const filtered = accounts
    .filter((a) =>
      `${a.label} ${providerName(a.provider)}`.toLowerCase().includes(query.toLowerCase()),
    )
    .filter((a) =>
      scope === "low"
        ? a.isActive && (a.status === "error" || a.status === "degraded")
        : scope === "off"
          ? !a.isActive
          : true,
    );
  const groups = useMemo(() => groupsOf(filtered), [filtered]);
  const allGroups = useMemo(() => groupsOf(accounts), [accounts]);

  const selAccount =
    sel?.kind === "account" ? (accounts.find((a) => a.id === sel.id) ?? null) : null;
  const selProvider = sel?.kind === "provider" ? sel.id : (selAccount?.provider ?? null);
  // Mobile only: the overview as its own screen (desktop shows it with nothing selected)

  // List rows: each provider group starts with its summary row, then its accounts.
  const rowId = (s: NonNullable<Sel>) => `${s.kind === "provider" ? "p" : "a"}:${s.id}`;
  const order = groups.flatMap((g) => [
    rowId({ kind: "provider", id: g.provider }),
    ...g.accounts.map((a) => rowId({ kind: "account", id: a.id })),
  ]);
  const listFailedNote = { open: listFailed, retrying: listing, onRetry: onRetryList };
  const listLoading = loading && !groups.length;
  const selRow = sel ? rowId(sel) : null;
  const pickRow = (id: string | null) =>
    setSel(id ? { kind: id.startsWith("p:") ? "provider" : "account", id: id.slice(2) } : null);
  useListKeyboard({ order, selected: selRow, onSelect: pickRow, searchRef });

  return (
    <div className="flex min-h-0 flex-1">
      <TopBarActions>
        <BulkMenu accounts={accounts} actions={actions} />
        <RefreshAll onRefresh={onRefreshAll} />
      </TopBarActions>

      <WorkbenchList
        label="Quota Tracker"
        selected={selRow}
        detailOpen={!!sel || overview}
        loading={listLoading}
        hints={[
          ["↑↓", "move"],
          ["/", "search"],
          ["esc", "overview"],
        ]}
        header={
          <div className="flex flex-col gap-(--space-8)">
            <SearchInput
              ref={searchRef}
              placeholder="Search accounts or providers"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              shortcut="/"
            />
            <Segmented<Scope>
              label="Show accounts"
              value={scope}
              onChange={setScope}
              options={[
                { value: "all", label: loading ? "All" : `All · ${accounts.length}` },
                { value: "low", label: "Running low" },
                { value: "off", label: "Turned off" },
              ]}
            />
            <ListFailedNote {...listFailedNote} className="md:hidden" />
          </div>
        }
      >
        <WorkbenchOverviewRow
          icon="data_usage"
          subtitle="Capacity left and when limits come back"
          onClick={() => setOverview(true)}
        />
        {listLoading ? (
          <ListSkeleton />
        ) : !groups.length && query ? (
          <NoMatches query={query} />
        ) : !groups.length && scope === "low" && someRoutingUnread(accounts) ? (
          <ListMessage>{LIMITS_NOT_READ}</ListMessage>
        ) : !groups.length ? (
          <ListMessage>
            No accounts are {scope === "low" ? "running low" : "turned off"}.
          </ListMessage>
        ) : (
          <>
            {groups.map((g) => (
              <ListGroup
                key={g.provider}
                title={providerName(g.provider)}
                count={g.accounts.length}
              >
                <ListRow
                  id={rowId({ kind: "provider", id: g.provider })}
                  active={sel?.kind === "provider" && sel.id === g.provider}
                  onClick={() => setSel({ kind: "provider", id: g.provider })}
                  leading={
                    <ProviderLogo
                      providerId={g.provider}
                      name={providerName(g.provider)}
                      size="row"
                    />
                  }
                  title="Capacity and resets"
                  subtitle={`${g.accounts.filter((a) => a.isActive).length} of ${g.accounts.length} routing`}
                  trailing={<StatusDot status={g.status} />}
                />
                {g.accounts.map((a) => (
                  <AccountRow
                    key={a.id}
                    id={rowId({ kind: "account", id: a.id })}
                    a={a}
                    now={now}
                    active={sel?.kind === "account" && sel.id === a.id}
                    hovered={hover === a.id}
                    onClick={() => setSel({ kind: "account", id: a.id })}
                  />
                ))}
              </ListGroup>
            ))}
          </>
        )}
      </WorkbenchList>

      <WorkbenchDetail
        detailOpen={!!sel || overview}
        backLabel={
          sel?.kind === "account" && selProvider ? providerName(selProvider) : "All accounts"
        }
        onBack={() =>
          sel?.kind === "account" && selProvider
            ? setSel({ kind: "provider", id: selProvider })
            : sel
              ? setSel(null)
              : setOverview(false)
        }
      >
        <div className="mx-auto max-w-4xl space-y-8 px-4 py-6 md:space-y-10 md:px-8 md:py-8">
          <ListFailedNote {...listFailedNote} />
          {selAccount ? (
            <AccountDetail
              a={selAccount}
              listFailed={listFailed}
              siblings={accounts.filter(
                (x) => x.provider === selAccount.provider && x.id !== selAccount.id,
              )}
              now={now}
              span={span}
              setSpan={setSpan}
              actions={actions}
              onPick={(id) => setSel({ kind: "account", id })}
            />
          ) : selProvider && allGroups.some((g) => g.provider === selProvider) ? (
            <ProviderDetail
              group={allGroups.find((g) => g.provider === selProvider)!}
              listFailed={listFailed}
              now={now}
              span={span}
              setSpan={setSpan}
              hover={hover}
              setHover={setHover}
              onPick={(id) => setSel({ kind: "account", id })}
              actions={actions}
            />
          ) : sel && !loading ? (
            <EmptyState
              variant="empty"
              icon="search_off"
              title={`This ${sel.kind} isn't tracked any more`}
            >
              Pick another from the list.
            </EmptyState>
          ) : (
            <>
              <div>
                <h1 className="font-display text-3xl">Quota</h1>
                <p className="mt-1 text-[13px] text-text-muted">
                  {loading ? (
                    "Reading limits from your providers…"
                  ) : (
                    <>
                      <strong className="font-medium text-text">
                        {accounts.filter((a) => a.isActive).length} of {plural(accounts.length)}
                      </strong>{" "}
                      routing across {allGroups.length} provider
                      {allGroups.length === 1 ? "" : "s"}
                    </>
                  )}
                </p>
              </div>
              <ResetTimeline
                accounts={accounts}
                now={now}
                span={span}
                setSpan={setSpan}
                highlight={hover}
                onHover={setHover}
                onPick={(id) => setSel({ kind: "account", id })}
                title="Coming back"
                listFailed={listFailed}
                loading={loading}
              />
              <section className="space-y-3">
                <div>
                  <h2 className="font-display text-xl">Capacity left</h2>
                  <p className="text-xs text-text-muted">
                    One segment per account, filled to what it has left. Turned-off accounts
                    aren&rsquo;t counted.
                  </p>
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  {loading && !allGroups.length && [0, 1].map((i) => <CapacitySkeleton key={i} />)}
                  {allGroups.map((g) => (
                    <CapacityCard
                      key={g.provider}
                      group={g}
                      listFailed={listFailed}
                      now={now}
                      onOpen={() => setSel({ kind: "provider", id: g.provider })}
                      hover={hover}
                      setHover={setHover}
                    />
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </WorkbenchDetail>
    </div>
  );
}

const ONE_LINE_OF_BARS: QuotaWindow[] = [{ key: "", name: "", remaining: null }];

/** List row: account name + every window as a labeled mini bar. */
function AccountRow({
  id,
  a,
  now,
  active,
  hovered,
  onClick,
}: {
  id: string;
  a: QuotaAccount;
  now: number;
  active: boolean;
  hovered: boolean;
  onClick: () => void;
}) {
  const reading = a.loading && !a.windows.length;
  const shown = reading ? ONE_LINE_OF_BARS : a.windows.slice(0, 3);
  return (
    <ListRow
      id={id}
      active={active}
      onClick={onClick}
      version={a.worst}
      className={cn(hovered && !active && "bg-surface-2", !a.isActive && "opacity-55")}
      leading={
        <span className="grid w-(--cf-avatar) shrink-0 place-items-center">
          <StatusDot status={a.status} />
        </span>
      }
      title={
        <>
          {a.label}
          {a.plan && (
            <>
              <InlineGap />
              <span className="text-[10px] leading-none text-text-subtle">{a.plan}</span>
            </>
          )}
        </>
      }
      trailing={
        a.nextReset && (
          <span className="shrink-0 self-start text-[10px] tabular-nums text-text-subtle">
            <ResetCountdown at={a.nextReset} now={now} />
          </span>
        )
      }
      subtitle={
        a.error ? (
          <span className="text-danger-text">{a.error}</span>
        ) : shown.length ? (
          <span
            className={cn(
              "relative mt-1 flex flex-wrap gap-x-3 gap-y-1 transition-opacity duration-300",
              a.loading && !reading && "opacity-60",
            )}
          >
            {reading && <span className="absolute inset-0 flex items-center">Reading limits…</span>}
            {shown.map((w) => (
              <span key={w.name} className={cn("min-w-0 flex-auto", reading && "invisible")}>
                <span className="flex justify-between gap-1 text-[10px]">
                  <span className="truncate">{shortName(w.name)}</span>
                  <span
                    className={cn(
                      "tabular-nums text-text",
                      w.remaining != null && w.remaining <= EXHAUSTED && "text-danger-text",
                    )}
                  >
                    {pctText(w)}
                  </span>
                </span>
                <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-surface-3">
                  <span
                    className={cn("block h-full rounded-full", barTone(w.remaining))}
                    style={{
                      width: w.remaining == null ? "100%" : `${Math.max(3, w.remaining)}%`,
                      opacity: w.remaining == null ? 0.35 : 1,
                    }}
                  />
                </span>
              </span>
            ))}
          </span>
        ) : a.unread ? (
          LIMITS_NOT_READ
        ) : (
          "No limits reported"
        )
      }
    />
  );
}

/** Per-provider capacity: one bar per window type, one segment per active account. */
function Capacity({
  group,
  listFailed,
  now,
  hover,
  setHover,
  onPick,
}: {
  group: Group;
  listFailed: boolean;
  now: number;
  hover?: string | null;
  setHover?: (id: string | null) => void;
  onPick?: (id: string) => void;
}) {
  const routing = group.accounts.filter((a) => a.isActive);
  const live = routing.filter((a) => !a.error);
  const cells = live.flatMap((a) => a.windows.map((w) => ({ a, w, label: windowLabel(w.name) })));
  const kinds = [...new Set(cells.map((c) => c.label))].map((label) => ({
    label,
    cells: cells.filter((c) => c.label === label),
  }));
  if (!kinds.length && (listFailed || live.length) && routing.some((a) => a.loading))
    return (
      <div className="space-y-3" aria-hidden>
        <div className="space-y-1">
          <div className="relative flex items-baseline justify-between gap-2 text-[11px]">
            <span className="invisible">Weekly</span>
            <Skeleton className="absolute inset-y-[3px] start-0 w-1/3" />
          </div>
          <Skeleton className="h-2.5 rounded-[3px]" />
        </div>
      </div>
    );
  if (!live.length)
    return <p className="text-xs text-text-muted">No active accounts with readable quota.</p>;
  if (!kinds.length && someRoutingUnread(live))
    return <p className="text-xs text-text-muted">{LIMITS_NOT_READ}</p>;
  return (
    <div className="space-y-3">
      {kinds.map((k) => {
        const pct = k.cells.filter((c) => c.w.remaining != null);
        const sum = pct.reduce((s, c) => s + (c.w.remaining ?? 0), 0) / 100;
        const usable = pct.filter((c) => (c.w.remaining ?? 0) > EXHAUSTED).length;
        const nextReset = k.cells
          .map((c) => c.w.resetAt)
          .filter((r): r is string => !!r && new Date(r).getTime() > now)
          .sort()[0];
        return (
          <div key={k.label} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="text-text-muted">{k.label}</span>
              <span className="tabular-nums">
                {pct.length ? (
                  <>
                    <b className={cn("font-semibold", usable === 0 && "text-danger-text")}>
                      {usable}
                    </b>
                    <span className="text-text-muted">
                      {" "}
                      of {pct.length} usable · {sum.toFixed(1)} accounts&rsquo; worth
                    </span>
                  </>
                ) : (
                  <span className="text-text-muted">{pctText(k.cells[0].w)}</span>
                )}
                {nextReset && (
                  <span className="text-text-subtle">
                    {" "}
                    · <ResetCountdown at={nextReset} now={now} />
                  </span>
                )}
              </span>
            </div>
            <div className="flex gap-0.5">
              {k.cells.map((c) => (
                <button
                  key={c.a.id}
                  type="button"
                  aria-label={`${c.a.label}: ${pctText(c.w)} left`}
                  onMouseEnter={() => setHover?.(c.a.id)}
                  onMouseLeave={() => setHover?.(null)}
                  onClick={() => onPick?.(c.a.id)}
                  title={`${c.a.label}: ${pctText(c.w)} left${c.w.resetAt ? ` · resets in ${untilText(c.w.resetAt, now)}` : ""}`}
                  className={cn(
                    "relative h-2.5 flex-1 overflow-hidden rounded-[3px] bg-surface-3 transition",
                    hover && hover !== c.a.id && "opacity-40",
                  )}
                >
                  <span
                    className={cn("absolute inset-y-0 start-0", barTone(c.w.remaining))}
                    style={{
                      width: c.w.remaining == null ? "100%" : `${Math.max(0, c.w.remaining)}%`,
                      opacity: c.w.remaining == null ? 0.35 : 1,
                    }}
                  />
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CapacityCard({
  group,
  listFailed,
  now,
  onOpen,
  hover,
  setHover,
}: {
  group: Group;
  listFailed: boolean;
  now: number;
  onOpen: () => void;
  hover: string | null;
  setHover: (id: string | null) => void;
}) {
  const off = group.accounts.filter((a) => !a.isActive).length;
  const broken = group.accounts.filter((a) => a.isActive && a.error).length;
  return (
    <Panel className={cn("space-y-4 p-4", group.status === "error" && "border-danger-border")}>
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-(--ui-target) w-full items-center gap-2 text-start"
      >
        <ProviderLogo providerId={group.provider} name={providerName(group.provider)} size="row" />
        <span className="font-medium">{providerName(group.provider)}</span>
        <span className="text-xs text-text-subtle">{group.accounts.length}</span>
        <span className="ms-auto flex items-center gap-1.5">
          {off > 0 && <Tag>{off} off</Tag>}
          {broken > 0 && <Tag tone="danger">{broken} can&rsquo;t read</Tag>}
          <Icon name="chevron_right" size={18} className="text-text-subtle" />
        </span>
      </button>
      <Capacity
        group={group}
        listFailed={listFailed}
        now={now}
        hover={hover}
        setHover={setHover}
        onPick={onOpen}
      />
    </Panel>
  );
}

function ProviderDetail({
  group,
  listFailed,
  now,
  span,
  setSpan,
  hover,
  setHover,
  onPick,
  actions,
}: {
  group: Group;
  listFailed: boolean;
  now: number;
  span: Span;
  setSpan: (s: Span) => void;
  hover: string | null;
  setHover: (id: string | null) => void;
  onPick: (id: string) => void;
  actions: Actions;
}) {
  return (
    <>
      <div className="flex items-center gap-3">
        <ProviderLogo providerId={group.provider} name={providerName(group.provider)} size="tile" />
        <div>
          <h1 className="font-display text-3xl">{providerName(group.provider)}</h1>
          <p className="mt-1 text-sm text-text-muted">
            {group.accounts.length} account{group.accounts.length === 1 ? "" : "s"} ·{" "}
            {group.accounts.filter((a) => a.isActive).length} routing
          </p>
        </div>
      </div>
      <Panel className="p-5">
        <Capacity
          group={group}
          listFailed={listFailed}
          now={now}
          hover={hover}
          setHover={setHover}
          onPick={onPick}
        />
      </Panel>
      <ResetTimeline
        accounts={group.accounts}
        now={now}
        span={span}
        setSpan={setSpan}
        highlight={hover}
        onHover={setHover}
        onPick={onPick}
        title="Coming back"
        listFailed={listFailed}
      />
      <section className="space-y-3">
        <h2 className="font-display text-xl">Accounts</h2>
        <Panel className="divide-y divide-border">
          {group.accounts.map((a) => (
            <div
              key={a.id}
              onMouseEnter={() => setHover(a.id)}
              onMouseLeave={() => setHover(null)}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4 px-4 py-3",
                hover === a.id && "bg-surface-2/60",
                !a.isActive && "opacity-60",
              )}
            >
              <div className="min-w-0 space-y-2.5">
                <button
                  type="button"
                  onClick={() => onPick(a.id)}
                  className="flex min-h-(--ui-target) min-w-(--ui-target) flex-wrap items-center gap-x-2 gap-y-1 text-start"
                >
                  <span className="min-w-0 wrap-anywhere text-[13px] font-medium hover:text-accent-text">
                    {a.label}
                  </span>
                  {a.plan && <Tag>{a.plan}</Tag>}
                  <AccountStatus a={a} />
                </button>
                {a.error && <p className="text-xs text-danger-text">{a.error}</p>}
                {a.windows.length > 0 && (
                  <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                    {a.windows.map((w) => (
                      <WindowBar key={w.name} w={w} now={now} size="sm" />
                    ))}
                  </div>
                )}
              </div>
              <AccountActions a={a} actions={actions} compact />
            </div>
          ))}
        </Panel>
      </section>
    </>
  );
}

function AccountDetail({
  a,
  siblings,
  listFailed,
  now,
  span,
  setSpan,
  actions,
  onPick,
}: {
  a: QuotaAccount;
  siblings: QuotaAccount[];
  listFailed: boolean;
  now: number;
  span: Span;
  setSpan: (s: Span) => void;
  actions: Actions;
  onPick: (id: string) => void;
}) {
  const unreadable = Boolean(a.error) && !a.windows.length;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <ProviderLogo providerId={a.provider} name={providerName(a.provider)} size="tile" />
          <div>
            <h1 className="wrap-anywhere font-display text-2xl sm:text-3xl">{a.label}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 whitespace-nowrap text-sm text-text-muted">
              {providerName(a.provider)}
              {a.plan && (
                <span className="flex gap-1">
                  · <span>{a.plan}</span>
                </span>
              )}
              <span className="flex items-center gap-2">
                · <AccountStatus a={a} />
              </span>
            </div>
          </div>
        </div>
        <AccountActions a={a} actions={actions} />
      </div>
      {a.error && !unreadable && (
        <Note tone="danger">
          Couldn&apos;t refresh this account&apos;s limits, so these may be out of date. {a.error}
        </Note>
      )}
      {unreadable ? (
        <EmptyState
          variant="failed"
          title="Couldn't read this account's limits"
          action={
            <Button
              variant="tonal"
              icon="refresh"
              loading={a.loading}
              onClick={() => actions.refreshOne(a.id)}
            >
              Retry
            </Button>
          }
        >
          {a.error}
        </EmptyState>
      ) : (
        <Panel className="grid gap-x-8 gap-y-6 p-6 sm:grid-cols-2">
          {a.windows.map((w) => (
            <div key={w.name} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <WindowBar w={w} now={now} />
              </div>
              {w.key && (
                <IconButton
                  icon="visibility_off"
                  label="Hide this limit for every account of this provider"
                  onClick={() => void actions.setHidden(a.provider, w.key, true)}
                />
              )}
            </div>
          ))}
          {!a.windows.length &&
            (a.loading ? (
              [0, 1].map((i) => (
                <div key={i} className="space-y-1.5">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-1.5 rounded-full" />
                  <Skeleton className="h-3.5 w-1/2" />
                </div>
              ))
            ) : (
              <p className="text-sm text-text-muted">
                {a.unread ? LIMITS_NOT_READ : "No limits reported."}
              </p>
            ))}
        </Panel>
      )}
      {a.hidden.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
          Hidden for all {providerName(a.provider)} accounts:
          {a.hidden.map((w) => (
            <Button
              key={w.key}
              icon="visibility"
              onClick={() => void actions.setHidden(a.provider, w.key, false)}
            >
              Show {windowLabel(w.name)}
            </Button>
          ))}
        </p>
      )}
      <ResetTimeline
        accounts={[a]}
        now={now}
        span={span}
        setSpan={setSpan}
        title="Comes back"
        listFailed={listFailed}
      />
      {siblings.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-xl">Other {providerName(a.provider)} accounts</h2>
          <Panel className="divide-y divide-border">
            {siblings.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onPick(s.id)}
                className="flex min-h-(--ui-target) w-full items-center gap-3 px-4 py-2.5 text-start text-[13px] hover:bg-surface-2/60"
              >
                <StatusDot status={s.status} />
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                <span className="text-xs text-text-muted">{statusWord(s)}</span>
                <span
                  className={cn(
                    "w-12 text-end text-xs tabular-nums",
                    s.worst != null && s.worst < LOW && "text-danger-text",
                  )}
                >
                  {s.worst != null ? `${Math.round(s.worst)}%` : "—"}
                </span>
              </button>
            ))}
          </Panel>
        </section>
      )}
      <p className="text-xs text-text-subtle">
        {(() => {
          const p = actions.autoPingFor(a);
          return p.schedule
            ? "Auto-ping is on a schedule. "
            : p.reactive
              ? "Auto-ping starts a new window after each reset. "
              : "";
        })()}
        Limits refresh every minute{a.provider === "claude" ? " (Claude every 10 minutes)" : ""}.
      </p>
    </>
  );
}

function RefreshAll({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      icon="refresh"
      phoneIcon
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onRefresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      Refresh all
    </Button>
  );
}

/** Bulk routing: turn off accounts that are out of quota / back on once refilled. */
function BulkMenu({ accounts, actions }: { accounts: QuotaAccount[]; actions: Actions }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | "off" | "on">(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const depleted = accounts.filter(
    (a) => a.isActive && !a.error && a.worst != null && a.worst <= EXHAUSTED,
  );
  const refilled = accounts.filter(
    (a) => !a.isActive && !a.error && a.worst != null && a.worst > EXHAUSTED,
  );
  const target = confirm === "off" ? depleted : refilled;
  return (
    <>
      <IconButton
        ref={ref}
        icon="more_horiz"
        label="Pause or resume accounts"
        onClick={() => setOpen(!open)}
      />
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={ref}
        side="bottom-end"
        className="w-80 py-1"
      >
        <MenuItem
          icon="pause_circle"
          detail={
            depleted.length
              ? `Stop routing to accounts with ${EXHAUSTED}% or less left until you resume them.`
              : "No active account is out of quota right now."
          }
          trailing={<Tag>{depleted.length}</Tag>}
          disabled={depleted.length === 0}
          onClick={() => (setOpen(false), setConfirm("off"))}
        >
          Pause exhausted accounts
        </MenuItem>
        <MenuItem
          icon="play_circle"
          detail={
            refilled.length
              ? "Route to turned-off accounts again now that they have quota left."
              : "No turned-off account has quota left right now."
          }
          trailing={<Tag>{refilled.length}</Tag>}
          disabled={refilled.length === 0}
          onClick={() => (setOpen(false), setConfirm("on"))}
        >
          Resume refilled accounts
        </MenuItem>
      </Popover>
      <ConfirmDialog
        open={confirm != null}
        onClose={() => setConfirm(null)}
        loading={busy}
        variant={confirm === "off" ? "danger" : "primary"}
        confirmIcon={confirm === "off" ? "pause" : "play_arrow"}
        title={confirm === "off" ? "Pause exhausted accounts?" : "Resume refilled accounts?"}
        message={
          confirm === "off"
            ? `${plural(target.length)} will stop receiving requests until you resume them: ${target.map((a) => a.label).join(", ")}.`
            : `${plural(target.length)} will receive requests again: ${target.map((a) => a.label).join(", ")}.`
        }
        confirmText={confirm === "off" ? "Pause accounts" : "Resume accounts"}
        onConfirm={async () => {
          setBusy(true);
          try {
            await actions.setActive(
              target.map((a) => a.id),
              confirm === "on",
            );
          } finally {
            setBusy(false);
            setConfirm(null);
          }
        }}
      />
    </>
  );
}

const plural = (n: number) => (n === 1 ? "1 account" : `${n} accounts`);
