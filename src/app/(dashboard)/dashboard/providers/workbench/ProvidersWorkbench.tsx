"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AddButton,
  Button,
  Icon,
  InlineStat,
  ListAddRow,
  ListGroup,
  ListMessage,
  ListRow,
  NoMatches,
  ProviderLogo,
  SearchInput,
  Segmented,
  StatusDot,
  Tag,
  TopBarActions,
  TopBarContent,
  needsAttention,
  cn,
  ListSkeleton,
  WorkbenchDetail,
  WorkbenchList,
  WorkbenchOverviewRow,
  useListKeyboard,
  useWorkbenchHistory,
} from "@/ui";
import { LoadFailed } from "../../LoadFailed";
import { KIND_LABEL, cooldownsOf, versionOf, type ProviderEntry } from "../model";
import { useProviders } from "../useProviders";
import { ProviderOverview } from "./ProviderOverview";
import { ProviderDetail } from "./ProviderDetail";
import { CustomEndpointForm, TEMPLATES } from "./CustomEndpointForm";
import { isLive, totalsOf } from "./totals";

const DETAIL_PARAMS = ["p", "view"];
type Scope = "live" | "all";

export function ProvidersWorkbench() {
  const api = useProviders();
  if (api.failed)
    return (
      <LoadFailed
        title="Couldn't load your providers"
        loading={api.refreshing}
        onRetry={() => void api.refresh()}
        className="p-8"
      />
    );
  return <Workbench api={api} />;
}

function Workbench({ api }: { api: ReturnType<typeof useProviders> }) {
  const router = useRouter();
  const { goTo, closeDeleted } = useWorkbenchHistory(DETAIL_PARAMS);
  const pathname = usePathname();
  const params = useSearchParams();
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const inAddress = params.get("p");
  const sel = inAddress && deletedIds.includes(inAddress) ? null : inAddress;
  const providers = useMemo(
    () => api.providers.filter(({ id }) => !deletedIds.includes(id)),
    [api.providers, deletedIds],
  );
  const {
    loading,
    dataVersion,
    live: streamUp,
    testing,
    refresh,
    setConnectionActive,
    runTest,
    clearCooldown,
  } = api;
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<Scope>("live");
  const searchRef = useRef<HTMLInputElement>(null);

  const hrefFor = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(params.toString());
      next.delete("view");
      if (id) next.set("p", id);
      else next.delete("p");
      const qs = next.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [params, pathname],
  );
  const select = (id: string | null) => goTo(hrefFor(id));
  const leaveDeleted = (id: string) => {
    setDeletedIds((ids) => [...ids, id]);
    closeDeleted("p", id);
    void refresh();
  };

  // Mobile only: the overview as its own screen (desktop shows it with nothing selected)
  const overview = !sel && params.get("view") === "overview";
  const openOverview = () => {
    const next = new URLSearchParams(params.toString());
    next.set("view", "overview");
    goTo(`${pathname}?${next}`);
  };
  const showAllProviders = () => {
    setQ("");
    setScope("all");
    select(null);
  };

  const totals = useMemo(() => (loading ? null : totalsOf(providers)), [loading, providers]);
  const attention = providers.filter((p) => needsAttention(p.status));
  const needle = q.trim().toLowerCase();
  const matches = (p: { name: string; id: string }) =>
    !needle || p.name.toLowerCase().includes(needle) || p.id.toLowerCase().includes(needle);
  const searching = !!needle;

  const visible = providers.filter(
    (p) => matches(p) && (scope === "all" || searching || isLive(p)),
  );
  const templates = TEMPLATES.filter(
    (t) => !needle || `${t.name} custom compatible endpoint`.toLowerCase().includes(needle),
  );
  const groups: { title: string; tone?: "danger"; items: ProviderEntry[] | typeof TEMPLATES }[] = [
    {
      title: "Needs attention",
      tone: "danger" as const,
      items: visible.filter((p) => needsAttention(p.status)),
    },
    {
      title: scope === "live" ? "Live" : "Connected",
      items: visible.filter((p) => !needsAttention(p.status) && p.status !== "none"),
    },
    { title: "Add custom endpoint", items: scope === "all" || searching ? templates : [] },
    { title: "Available", items: visible.filter((p) => p.status === "none") },
  ].filter((g) => g.items.length > 0);
  const order = groups.flatMap((g) => g.items.map((i) => i.id));

  const current = providers.find((p) => p.id === sel) ?? null;
  const template = TEMPLATES.find((t) => t.id === sel) ?? null;

  useListKeyboard({
    order,
    selected: sel,
    onSelect: select,
    searchRef,
    onEnter: (id) =>
      current?.id === id && router.push(`/dashboard/providers/${encodeURIComponent(id)}`),
  });

  return (
    <>
      <TopBarContent>
        <InlineStat value={totals?.live} label="live" />
        <span className="hidden lg:contents">
          <InlineStat
            value={totals?.healthy}
            label={totals ? `of ${totals.accounts} accounts healthy` : "accounts healthy"}
          />
        </span>
        <InlineStat
          value={totals?.failing}
          label="failing"
          tone="danger"
          onClick={() => attention[0] && select(attention[0].id)}
        />
        <span className="hidden lg:contents">
          <InlineStat value={totals?.free} label="free, no-auth" />
        </span>
        <span
          className={cn(
            "ms-auto flex items-center gap-1.5 text-[11px]",
            streamUp ? "text-text-muted" : "text-text-subtle",
          )}
          title={
            streamUp
              ? "Updates stream in as they happen"
              : "Live updates disconnected — reconnecting"
          }
        >
          <StatusDot status={streamUp ? "ok" : "pending"} /> {streamUp ? "Live" : "Reconnecting"}
        </span>
      </TopBarContent>
      <TopBarActions>
        <Button
          icon="monitor_heart"
          loading={testing === "all"}
          disabled={!!testing && testing !== "all"}
          onClick={() => runTest("all")}
        >
          Health check
        </Button>
      </TopBarActions>

      <div className="flex min-h-0 flex-1">
        <WorkbenchList
          label="Providers"
          selected={sel}
          detailOpen={!!sel || overview}
          loading={loading}
          hints={[
            ["↑↓", "move"],
            ["↵", "open"],
            ["/", "search"],
            ["esc", "overview"],
          ]}
          header={
            <>
              <SearchInput
                ref={searchRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search providers"
                shortcut="/"
              />
              <Segmented<Scope>
                label="Show providers"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "live", label: totals ? `In use · ${totals.live}` : "In use" },
                  { value: "all", label: totals ? `All · ${totals.available}` : "All" },
                ]}
              />
            </>
          }
        >
          <WorkbenchOverviewRow
            icon="dns"
            subtitle="What needs attention, what's live"
            onClick={openOverview}
          />
          {loading ? (
            <ListSkeleton />
          ) : (
            <>
              {groups.map((g) => (
                <ListGroup key={g.title} title={g.title} count={g.items.length} tone={g.tone}>
                  {g.title === "Add custom endpoint"
                    ? TEMPLATES.filter((t) => g.items.some((i) => i.id === t.id)).map((t) => (
                        <ListRow
                          key={t.id}
                          id={t.id}
                          active={sel === t.id}
                          onClick={() => select(t.id)}
                          leading={<ProviderLogo src={t.icon} name={t.name} size="row" />}
                          title={t.name}
                          subtitle={t.hint}
                          trailing={<Icon name="add" size={18} className="text-text-subtle" />}
                        />
                      ))
                    : (g.items as ProviderEntry[]).map((p) => (
                        <ProviderRow
                          key={p.id}
                          p={p}
                          active={sel === p.id}
                          onClick={() => select(p.id)}
                        />
                      ))}
                </ListGroup>
              ))}
              {order.length === 0 &&
                (searching ? (
                  <NoMatches query={q} />
                ) : (
                  <ListMessage>No providers in use yet.</ListMessage>
                ))}
              {scope === "live" && !searching && (
                <div className="mt-2 space-y-2 px-2">
                  <ListAddRow onClick={() => setScope("all")}>Connect another provider</ListAddRow>
                  {TEMPLATES.map((t) => (
                    <AddButton
                      key={t.id}
                      onClick={() => select(t.id)}
                    >{`Add ${t.name} endpoint`}</AddButton>
                  ))}
                </div>
              )}
            </>
          )}
        </WorkbenchList>

        <WorkbenchDetail
          detailOpen={!!sel || overview}
          backLabel="All providers"
          onBack={() => select(null)}
        >
          {template ? (
            <CustomEndpointForm
              key={template.id}
              flavor={template.flavor}
              onCreated={async (node) => {
                await refresh();
                select(node.id);
              }}
            />
          ) : current ? (
            <ProviderDetail
              key={current.id}
              p={current}
              testing={testing}
              onTest={runTest}
              onSetActive={setConnectionActive}
              onClearCooldown={clearCooldown}
              liveVersion={dataVersion}
              onDeleted={() => leaveDeleted(current.id)}
            />
          ) : !totals ? null : (
            <ProviderOverview
              totals={totals}
              attention={attention}
              live={providers.filter((p) => isLive(p) && !needsAttention(p.status))}
              testing={testing}
              onTest={runTest}
              onSelect={select}
              onConnect={showAllProviders}
              hrefFor={hrefFor}
            />
          )}
        </WorkbenchDetail>
      </div>
    </>
  );
}

function ProviderRow({
  p,
  active,
  onClick,
}: {
  p: ProviderEntry;
  active: boolean;
  onClick: () => void;
}) {
  const unconfigured = p.status === "none";
  const cooling = cooldownsOf(p).length;
  return (
    <ListRow
      id={p.id}
      active={active}
      onClick={onClick}
      version={versionOf(p)}
      leading={
        <span className="relative shrink-0">
          <ProviderLogo
            providerId={p.id}
            src={p.iconSrc}
            name={p.name}
            size="row"
            className={unconfigured ? "opacity-50 grayscale" : ""}
          />
          <StatusDot
            status={p.status}
            className="absolute -bottom-0.5 -end-0.5 size-2 rounded-full ring-2 ring-pane"
          />
        </span>
      }
      title={p.name}
      subtitle={
        <>
          {KIND_LABEL[p.kind]}
          {p.stats.total > 0 && ` · ${p.stats.connected}/${p.stats.total} accounts`}
        </>
      }
      trailing={
        p.stats.errorCode ? (
          <Tag tone="danger" mono>
            {p.stats.errorCode}
          </Tag>
        ) : cooling > 0 ? (
          <Tag tone="warning" className="gap-0.5">
            <Icon name="schedule" size={11} />
            {cooling}
          </Tag>
        ) : undefined
      }
    />
  );
}
