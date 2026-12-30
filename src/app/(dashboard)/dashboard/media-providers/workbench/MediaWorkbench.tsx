"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Button,
  EmptyState,
  Icon,
  InlineStat,
  ListAddRow,
  ListGroup,
  ListRow,
  NoMatches,
  ProviderLogo,
  SearchInput,
  StatusDot,
  Tag,
  TopBarContent,
  cn,
  needsAttention,
  ListSkeleton,
  WorkbenchDetail,
  WorkbenchList,
  WorkbenchOverviewRow,
  useListKeyboard,
  useWorkbenchHistory,
} from "@/ui";
import { AddCustomEmbeddingModal } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { LoadFailed } from "../../LoadFailed";
import { useProviders } from "../../providers/useProviders";
import {
  DEFAULT_KIND,
  MEDIA_KINDS,
  buildMediaProviders,
  isLive,
  kindById,
  versionOf,
  type MediaCombo,
  type MediaEntry,
  type MediaKind,
} from "./model";
import { MediaDetail } from "./MediaDetail";
import { MediaComboDetail } from "./MediaComboDetail";
import { MediaOverview } from "./MediaOverview";

type Notify = { getState: () => { error: (m: string) => void } };
const notify = () => (useNotificationStore as unknown as Notify).getState();

const DETAIL_PARAMS = ["provider", "combo", "view"];
const COMBO_BASE: Record<string, string> = { webSearch: "search-combo", webFetch: "fetch-combo" };

type Item = { type: "provider"; p: MediaEntry } | { type: "combo"; c: MediaCombo };
const itemId = (i: Item) => (i.type === "provider" ? `p:${i.p.id}` : `c:${i.c.id}`);

type Selection = {
  kind?: string;
  provider?: string | null;
  combo?: string | null;
  view?: "overview";
};

function useMediaCombos() {
  const [combos, setCombos] = useState<MediaCombo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastLoadFailed, setLastLoadFailed] = useState(false);
  const newestSent = useRef(0);
  const newestAnswered = useRef(0);
  const load = useCallback(async () => {
    const thisLoad = ++newestSent.current;
    const overtaken = () => thisLoad < newestAnswered.current;
    const answered = ({ failed }: { failed: boolean }) => {
      newestAnswered.current = thisLoad;
      setLastLoadFailed(failed);
      setLoading(thisLoad < newestSent.current);
    };
    setLoading(true);
    try {
      const res = await fetch("/api/combos", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (overtaken()) return;
      setCombos((body.combos ?? []) as MediaCombo[]);
      answered({ failed: false });
    } catch (e) {
      if (overtaken()) return;
      answered({ failed: true });
      throw e;
    }
  }, []);
  const loadQuietly = useCallback(() => load().catch(() => {}), [load]);
  const refresh = () =>
    load().catch((e: Error) => notify().error(`Couldn't load combos: ${e.message}`));
  useEffect(() => {
    const t = setTimeout(() => void loadQuietly(), 0);
    return () => clearTimeout(t);
  }, [loadQuietly]);
  return {
    combos,
    loading,
    failed: combos === null && lastLoadFailed,
    lastLoadFailed,
    retry: loadQuietly,
    refresh,
  };
}

export function MediaWorkbench() {
  const params = useSearchParams();
  const kind = kindById(params.get("kind")) ?? kindById(DEFAULT_KIND)!;
  const comboInAddress = params.get("combo");
  const providersApi = useProviders();
  const combosApi = useMediaCombos();
  const needsCombos = !!(kind.combos || comboInAddress);
  if (providersApi.failed || (needsCombos && combosApi.failed))
    return (
      <LoadFailed
        title={providersApi.failed ? "Couldn't load your providers" : "Couldn't load your combos"}
        loading={providersApi.refreshing || combosApi.loading}
        onRetry={() => {
          void providersApi.refresh();
          void combosApi.retry();
        }}
        className="p-8"
      />
    );
  return (
    <Workbench
      kind={kind}
      comboInAddress={comboInAddress}
      providersApi={providersApi}
      combosApi={combosApi}
      combosMissing={needsCombos && combosApi.combos === null}
    />
  );
}

const withoutDeleted = <T extends { id: string }>(items: T[], deletedIds: string[]) =>
  items.filter((item) => !deletedIds.includes(item.id));

function Workbench({
  kind,
  comboInAddress,
  providersApi,
  combosApi,
  combosMissing,
}: {
  kind: MediaKind;
  comboInAddress: string | null;
  providersApi: ReturnType<typeof useProviders>;
  combosApi: ReturnType<typeof useMediaCombos>;
  combosMissing: boolean;
}) {
  const { refresh: refreshCombos } = combosApi;
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const unlessDeleted = (id: string | null) => (id && deletedIds.includes(id) ? null : id);
  const combos = combosApi.combos && withoutDeleted(combosApi.combos, deletedIds);
  const { goTo, closeDeleted } = useWorkbenchHistory(DETAIL_PARAMS);
  const pathname = usePathname();
  const params = useSearchParams();
  const selCombo = unlessDeleted(comboInAddress);
  const selProvider = unlessDeleted(params.get("provider"));
  const {
    connections,
    nodes,
    loading,
    live,
    testing,
    dataVersion,
    refresh,
    runTest,
    setConnectionActive,
  } = providersApi;
  const [q, setQ] = useState("");
  const [addingEmbedding, setAddingEmbedding] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const hrefFor = useCallback(
    (next: Selection) => {
      const sp = new URLSearchParams(params.toString());
      const set = (k: string, v: string | null | undefined) => {
        if (v === undefined) return;
        if (v) sp.set(k, v);
        else sp.delete(k);
      };
      set("kind", next.kind);
      set("provider", next.provider);
      set("combo", next.combo);
      set("view", next.view ?? null);
      const qs = sp.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [params, pathname],
  );
  const navigate = useCallback((next: Selection) => goTo(hrefFor(next)), [hrefFor, goTo]);
  const selectItem = useCallback(
    (i: Item | null) =>
      navigate(
        i?.type === "combo"
          ? { kind: kind.id, provider: null, combo: i.c.id }
          : { kind: kind.id, provider: i?.type === "provider" ? i.p.id : null, combo: null },
      ),
    [navigate, kind.id],
  );
  const leaveDeleted = (detailParam: "provider" | "combo", id: string) => {
    setDeletedIds((ids) => [...ids, id]);
    closeDeleted(detailParam, id);
  };

  // Old /media-providers/combo/[id] links only know the combo: take its kind from the combo.
  const combo = combos?.find((c) => c.id === selCombo) ?? null;
  useEffect(() => {
    if (combo?.kind && combo.kind !== params.get("kind") && kindById(combo.kind))
      navigate({ kind: combo.kind });
  }, [combo, params, navigate]);

  const providers = useMemo(
    () => buildMediaProviders(kind.id, connections, withoutDeleted(nodes, deletedIds)),
    [kind.id, connections, nodes, deletedIds],
  );
  const kindCombos = (combos ?? []).filter((c) => c.kind === kind.id);
  const needle = q.trim().toLowerCase();
  const match = (s: string) => !needle || s.toLowerCase().includes(needle);
  const visible = providers.filter((p) => match(p.name) || match(p.id));
  const groups: { title: string; tone?: "danger"; items: Item[] }[] = [
    {
      title: "Needs attention",
      tone: "danger" as const,
      items: visible.filter((p) => needsAttention(p.status)),
    },
    { title: "Connected", items: visible.filter((p) => !needsAttention(p.status) && isLive(p)) },
  ]
    .map((g) => ({ ...g, items: g.items.map((p): Item => ({ type: "provider", p })) }))
    .concat(
      kind.combos
        ? [
            {
              title: "Combos",
              items: kindCombos.filter((c) => match(c.name)).map((c) => ({ type: "combo", c })),
            },
          ]
        : [],
      [
        {
          title: "Available",
          items: visible
            .filter((p) => !isLive(p) && !needsAttention(p.status))
            .map((p) => ({ type: "provider", p })),
        },
      ],
    );
  const order = groups.flatMap((g) => g.items.map(itemId));
  const current = providers.find((p) => p.id === selProvider) ?? null;
  const selId = selCombo ? `c:${selCombo}` : selProvider ? `p:${selProvider}` : null;
  const hasSelection = selId !== null;
  const source = selCombo
    ? {
        title: "Couldn't load your combos",
        lastLoadFailed: combosApi.lastLoadFailed,
        loading: combosApi.loading,
        retry: combosApi.retry,
      }
    : {
        title: "Couldn't load your providers",
        lastLoadFailed: providersApi.lastLoadFailed,
        loading: providersApi.refreshing,
        retry: refresh,
      };
  const listLoading = loading || combosMissing;
  // Mobile only: the overview as its own screen (desktop shows it with nothing selected)
  const overview = !hasSelection && params.get("view") === "overview";

  const createCombo = async () => {
    const base = COMBO_BASE[kind.id] || `${kind.id}-combo`;
    const taken = new Set((combos ?? []).map((c) => c.name));
    let name = base;
    for (let i = 1; taken.has(name); i++) name = `${base}-${i}`;
    try {
      const res = await fetch("/api/combos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, models: [], kind: kind.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await refreshCombos();
      navigate({ provider: null, combo: data.id });
    } catch (e) {
      notify().error(`Couldn't create the combo: ${(e as Error).message}`);
    }
  };

  useListKeyboard({
    order,
    selected: selId,
    onSelect: (id) =>
      selectItem(groups.flatMap((g) => g.items).find((i) => itemId(i) === id) ?? null),
    searchRef,
  });

  const liveCount = providers.filter(isLive).length;
  const failing = providers.filter((p) => needsAttention(p.status));

  return (
    <>
      <TopBarContent>
        <InlineStat
          value={loading ? null : liveCount}
          label={`${kind.short.toLowerCase()} providers live`}
        />
        <InlineStat
          value={loading ? null : failing.length}
          label="failing"
          tone="danger"
          onClick={() => failing[0] && navigate({ provider: failing[0].id, combo: null })}
        />
        <span
          className={cn(
            "ms-auto flex items-center gap-1.5 text-[11px]",
            live ? "text-text-muted" : "text-text-subtle",
          )}
          title={
            live ? "Updates stream in as they happen" : "Live updates disconnected — reconnecting"
          }
        >
          <StatusDot status={live ? "ok" : "pending"} /> {live ? "Live" : "Reconnecting"}
        </span>
      </TopBarContent>

      <div className="flex min-h-0 flex-1">
        <WorkbenchList
          label="Media Providers"
          selected={selId}
          detailOpen={hasSelection || overview}
          loading={listLoading}
          hints={[
            ["↑↓", "move"],
            ["/", "search"],
            ["esc", "overview"],
          ]}
          header={
            <>
              <KindSwitch
                value={kind.id}
                onChange={(k) => {
                  setQ("");
                  navigate({ kind: k, provider: null, combo: null });
                }}
              />
              <div className="flex items-center gap-2">
                <SearchInput
                  ref={searchRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={`Search ${kind.short.toLowerCase()} providers`}
                  shortcut="/"
                  className="min-w-0 flex-1"
                />
                {kind.combos && (
                  <Button icon="add" onClick={createCombo}>
                    New
                  </Button>
                )}
              </div>
            </>
          }
        >
          <WorkbenchOverviewRow
            icon={kind.icon}
            subtitle="Providers and combos at a glance"
            onClick={() => navigate({ view: "overview" })}
          />
          {listLoading ? (
            <ListSkeleton />
          ) : (
            <>
              {groups.map((g) => (
                <Fragment key={g.title}>
                  <ListGroup title={g.title} count={g.items.length} tone={g.tone}>
                    {g.items.map((i) =>
                      i.type === "provider" ? (
                        <MediaRow
                          key={i.p.id}
                          p={i.p}
                          active={selId === itemId(i)}
                          onClick={() => selectItem(i)}
                        />
                      ) : (
                        <ListRow
                          key={i.c.id}
                          id={itemId(i)}
                          active={selId === itemId(i)}
                          onClick={() => selectItem(i)}
                          leading={<Icon name="layers" size={20} className="text-accent" />}
                          title={
                            <span className="font-mono rtl:block rtl:truncate">{i.c.name}</span>
                          }
                          subtitle={`${i.c.models.length} provider${i.c.models.length === 1 ? "" : "s"}`}
                        />
                      ),
                    )}
                  </ListGroup>
                  {g.title === "Combos" && !needle && (
                    <ListAddRow onClick={createCombo}>
                      Add {kind.short.toLowerCase()} combo
                    </ListAddRow>
                  )}
                </Fragment>
              ))}
              {kind.id === "embedding" && !needle && (
                <ListAddRow onClick={() => setAddingEmbedding(true)}>
                  Add custom embedding
                </ListAddRow>
              )}
              {order.length === 0 && needle && <NoMatches query={q} />}
            </>
          )}
        </WorkbenchList>

        <WorkbenchDetail
          detailOpen={hasSelection || overview}
          backLabel={`All ${kind.short.toLowerCase()} providers`}
          onBack={() => selectItem(null)}
        >
          {combo ? (
            <MediaComboDetail
              key={combo.id}
              combo={combo}
              kind={kindById(combo.kind) ?? kind}
              connections={connections}
              onChanged={() => void refreshCombos()}
              onDeleted={() => {
                leaveDeleted("combo", combo.id);
                void refreshCombos();
              }}
            />
          ) : current ? (
            <MediaDetail
              key={`${current.id}:${kind.id}`}
              p={current}
              kind={kind}
              testing={testing}
              liveVersion={dataVersion}
              onTest={runTest}
              onSetActive={setConnectionActive}
              onSwitchKind={(k) => navigate({ kind: k })}
              onEdited={() => void refresh()}
              onDeleted={() => {
                leaveDeleted("provider", current.id);
                void refresh();
              }}
            />
          ) : listLoading ? null : hasSelection && source.lastLoadFailed ? (
            <LoadFailed
              title={source.title}
              loading={source.loading}
              onRetry={() => void source.retry()}
              className="p-8"
            />
          ) : hasSelection ? (
            <EmptyState
              variant="empty"
              title={
                selCombo
                  ? "This combo no longer exists"
                  : `No ${kind.label} provider “${selProvider}”`
              }
              className="p-8"
            >
              Pick another from the list.
            </EmptyState>
          ) : (
            <MediaOverview
              kind={kind}
              providers={providers}
              combos={kindCombos}
              onSelect={navigate}
              hrefFor={hrefFor}
              onCreateCombo={createCombo}
            />
          )}
        </WorkbenchDetail>
      </div>

      {kind.id === "embedding" && (
        <AddCustomEmbeddingModal
          isOpen={addingEmbedding}
          onClose={() => setAddingEmbedding(false)}
          onCreated={async (node) => {
            setAddingEmbedding(false);
            await refresh();
            navigate({ provider: node.id, combo: null });
          }}
        />
      )}
    </>
  );
}

/** Media kinds as a compact grid (10 kinds don't fit a Segmented). */
function KindSwitch({ value, onChange }: { value: string; onChange: (k: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Media kind" className="grid grid-cols-3 gap-1">
      {MEDIA_KINDS.map((k) => (
        <button
          key={k.id}
          type="button"
          role="radio"
          aria-checked={value === k.id}
          onClick={() => onChange(k.id)}
          title={k.label}
          className={cn(
            "flex min-w-0 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] transition-colors",
            value === k.id
              ? "bg-accent-soft font-medium text-accent-text ring-1 ring-accent-ring"
              : "text-text-muted hover:bg-surface-2 hover:text-text",
          )}
        >
          <Icon name={k.icon} size={17} filled={value === k.id} className="shrink-0" />
          <span className="w-full truncate text-center">{k.short}</span>
        </button>
      ))}
    </div>
  );
}

function MediaRow({ p, active, onClick }: { p: MediaEntry; active: boolean; onClick: () => void }) {
  return (
    <ListRow
      id={`p:${p.id}`}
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
            className={p.status === "none" ? "opacity-50 grayscale" : ""}
          />
          <StatusDot
            status={p.status}
            className="absolute -bottom-0.5 -end-0.5 size-2 rounded-full ring-2 ring-pane"
          />
        </span>
      }
      title={p.name}
      subtitle={
        p.noAuth
          ? "No key needed"
          : p.stats.total > 0
            ? `${p.stats.connected}/${p.stats.total} accounts`
            : p.custom
              ? "Custom endpoint"
              : "Not connected"
      }
      trailing={
        p.stats.errorCode ? (
          <Tag tone="danger" mono>
            {p.stats.errorCode}
          </Tag>
        ) : p.custom ? (
          <Tag>Custom</Tag>
        ) : undefined
      }
    />
  );
}
