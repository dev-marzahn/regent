"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import {
  Button,
  ConfirmDialog,
  ListAddRow,
  ListGroup,
  ListMessage,
  ListRow,
  ListSkeleton,
  MenuItem,
  NoMatches,
  Popover,
  SearchInput,
  StatusDot,
  TopBarActions,
  WorkbenchDetail,
  WorkbenchList,
  WorkbenchOverviewRow,
  needsAttention,
  useListKeyboard,
} from "@/ui";
import { LoadFailed } from "../../LoadFailed";
import {
  BatchImportDialog,
  NewPoolDialog,
  RELAYS,
  RELAY_ORDER,
  RelayDialog,
  type RelayKind,
} from "./dialogs";
import { Overview } from "./Overview";
import { PoolDetail } from "./PoolDetail";
import { RELAY_LABEL, STATUS_TEXT, poolStatus, type ProxyPool } from "./pools";
import { useProxyPools } from "./useProxyPools";

const PATH = "/dashboard/proxy-pools";

type Open = { kind: "new" } | { kind: "import" } | { kind: "relay"; relay: RelayKind } | null;

export function ProxyPoolsWorkbench() {
  const api = useProxyPools();
  const listLoading = !api.pools;
  const params = useSearchParams();
  const router = useRouter();
  const sel = params.get("pool");
  const current = api.list.find((p) => p.id === sel);
  // Mobile only: the overview as its own screen (desktop shows it with nothing selected)
  const overview = !current && params.get("view") === "overview";
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Open>(null);
  const [relayMenu, setRelayMenu] = useState(false);
  const relayRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const needle = q.trim().toLowerCase();
  const shown = needle
    ? api.list.filter(
        (p) => p.name.toLowerCase().includes(needle) || p.proxyUrl.toLowerCase().includes(needle),
      )
    : api.list;
  const failing = shown.filter((p) => needsAttention(poolStatus(p)));
  const rest = shown.filter((p) => !needsAttention(poolStatus(p)));
  const order = [...failing, ...rest].map((p) => p.id);

  const select = (id: string | null) =>
    router.replace(id ? `${PATH}?pool=${encodeURIComponent(id)}` : PATH, { scroll: false });
  const openOverview = () => router.replace(`${PATH}?view=overview`, { scroll: false });

  useListKeyboard({ order, selected: current?.id ?? null, onSelect: select, searchRef });

  const row = (p: ProxyPool) => {
    const testing = api.testingId === p.id;
    const kind = p.type && p.type !== "http" ? RELAY_LABEL[p.type] : null;
    return (
      <ListRow
        key={p.id}
        id={p.id}
        active={p.id === sel}
        onClick={() => select(p.id)}
        leading={<StatusDot status={testing ? "pending" : poolStatus(p)} />}
        title={p.name}
        subtitle={
          testing ? (
            <span className="text-accent-text">{STATUS_TEXT.pending}</span>
          ) : (
            <span className="font-mono">
              {kind ? `${kind} · ` : ""}
              {p.proxyUrl}
            </span>
          )
        }
        trailing={
          p.boundConnectionCount ? (
            <span className="text-[11px] text-text-subtle tabular-nums">
              {p.boundConnectionCount}
            </span>
          ) : null
        }
        version={`${poolStatus(p)}:${p.boundConnectionCount ?? 0}`}
      />
    );
  };

  if (api.failed)
    return (
      <LoadFailed
        title="Couldn't load your proxy pools"
        loading={api.loading}
        onRetry={() => void api.refresh()}
        className="p-8"
      />
    );

  return (
    <div className="flex min-h-0 flex-1">
      <TopBarActions>
        <Button
          ref={relayRef}
          size="sm"
          variant="secondary"
          icon="rocket_launch"
          aria-label="Deploy relay"
          onClick={() => setRelayMenu(true)}
        >
          <span className="hidden sm:inline">Deploy relay</span>
        </Button>
        <Popover
          open={relayMenu}
          onClose={() => setRelayMenu(false)}
          anchorRef={relayRef}
          side="bottom-end"
          className="w-52 py-1"
        >
          {RELAY_ORDER.map((k) => (
            <MenuItem
              key={k}
              icon={RELAYS[k].icon}
              onClick={() => {
                setRelayMenu(false);
                setOpen({ kind: "relay", relay: k });
              }}
            >
              {RELAYS[k].label}
            </MenuItem>
          ))}
        </Popover>
        <Button
          size="sm"
          variant="secondary"
          icon="upload"
          aria-label="Batch import"
          onClick={() => setOpen({ kind: "import" })}
        >
          <span className="hidden sm:inline">Batch import</span>
        </Button>
      </TopBarActions>

      <WorkbenchList
        selected={current?.id ?? null}
        detailOpen={!!current || overview}
        loading={listLoading}
        hints={[
          ["↑↓", "move"],
          ["/", "search"],
          ["esc", "overview"],
        ]}
        header={
          <div className="flex items-center gap-2">
            <SearchInput
              ref={searchRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search proxies"
              shortcut="/"
              className="min-w-0 flex-1"
            />
            <Button size="sm" icon="add" onClick={() => setOpen({ kind: "new" })}>
              New
            </Button>
          </div>
        }
      >
        <WorkbenchOverviewRow
          icon="lan"
          subtitle="Stats, health check, bulk actions"
          onClick={openOverview}
        />
        {listLoading ? (
          <ListSkeleton rows={5} />
        ) : (
          <>
            {failing.length > 0 && (
              <ListGroup title="Needs attention" count={failing.length} tone="danger">
                {failing.map(row)}
              </ListGroup>
            )}
            {rest.length > 0 && (
              <ListGroup title="Proxies" count={rest.length}>
                {rest.map(row)}
              </ListGroup>
            )}
            {shown.length === 0 &&
              (needle ? (
                <NoMatches query={q.trim()} />
              ) : (
                <ListMessage>No proxy pools yet.</ListMessage>
              ))}
            {!needle && (
              <ListAddRow onClick={() => setOpen({ kind: "new" })}>Add proxy pool</ListAddRow>
            )}
          </>
        )}
      </WorkbenchList>

      <WorkbenchDetail
        detailOpen={!!current || overview}
        backLabel="All proxies"
        onBack={() => select(null)}
      >
        {current ? (
          <PoolDetail
            key={`${current.id}:${current.updatedAt ?? ""}`}
            pool={current}
            api={api}
            onDeleted={() => select(null)}
          />
        ) : (
          <Overview api={api} onOpen={select} onAdd={() => setOpen({ kind: "new" })} />
        )}
      </WorkbenchDetail>

      {open?.kind === "new" && (
        <NewPoolDialog api={api} onClose={() => setOpen(null)} onCreated={select} />
      )}
      {open?.kind === "import" && <BatchImportDialog api={api} onClose={() => setOpen(null)} />}
      {open?.kind === "relay" && (
        <RelayDialog api={api} initialKind={open.relay} onClose={() => setOpen(null)} />
      )}
      <ConfirmDialog
        open={!!api.confirm}
        onClose={() => api.setConfirm(null)}
        onConfirm={() => void api.confirm?.onConfirm()}
        title={api.confirm?.title ?? "Confirm"}
        message={<span className="whitespace-pre-line">{api.confirm?.message}</span>}
        confirmText={api.confirm?.confirmText}
        loading={api.bulkBusy}
      />
    </div>
  );
}
