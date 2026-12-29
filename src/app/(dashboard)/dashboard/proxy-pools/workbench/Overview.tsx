"use client";

import { useEffect, useRef, useState } from "react";
import {
  filterProxyPools,
  getVisibleProxyPoolSelection,
  updateProxyPoolSelection,
} from "@/shared/utils/proxyPoolSelection";
import {
  AddButton,
  Button,
  Checkbox,
  EmptyState,
  Eyebrow,
  Panel,
  Segmented,
  Sentence,
  StatGrid,
  StatusDot,
  Tag,
  needsAttention,
} from "@/ui";
import { cn } from "@/ui/cn";
import { RELAY_LABEL, poolStatus, type ProxyPool } from "./pools";
import type { ProxyPoolsApi } from "./useProxyPools";

type StatusFilter = "all" | "enabled" | "disabled";

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
];

const SUMMARY =
  "<b>{active} active {active|proxy|proxies}</b> of {total}, used by <b>{connections} {connections|connection|connections}</b>. Assign a pool to a connection on its provider page.";
const SUMMARY_WITH_UNREACHABLE =
  "<b>{active} active {active|proxy|proxies}</b> of {total}, used by <b>{connections} {connections|connection|connections}</b> · {unreachable} unreachable. Assign a pool to a connection on its provider page.";

/** Summary, stats, and the bulk table (select → activate / deactivate / test / delete). */
export function Overview({
  api,
  onOpen,
  onAdd,
}: {
  api: ProxyPoolsApi;
  onOpen: (id: string) => void;
  onAdd: () => void;
}) {
  const list = api.list;
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [picked, setPicked] = useState<string[]>([]);
  const anchorRef = useRef<string | null>(null);
  const visible: ProxyPool[] = filterProxyPools(list, filter);
  const visibleRef = useRef(visible);
  useEffect(() => {
    visibleRef.current = visible;
  });
  // Bulk actions only ever target rows the filter shows.
  const selected: string[] = getVisibleProxyPoolSelection(visible, picked);
  const visibleIds = visible.map((p) => p.id);
  const targets = selected.length ? selected : visibleIds;
  const all = visible.length > 0 && selected.length === visible.length;
  const busy = api.bulkBusy || !!api.health;
  const active = list.filter((p) => p.isActive).length;
  const failing = list.filter((p) => needsAttention(poolStatus(p))).length;
  const bound = list.reduce((n, p) => n + (p.boundConnectionCount || 0), 0);

  const clear = () => {
    setPicked([]);
    anchorRef.current = null;
  };
  const showOnly = (next: StatusFilter) => {
    if (busy) return;
    setFilter(next);
    clear();
  };
  /** Shift+click extends from the last clicked row, selecting or clearing the whole range. */
  const toggle = (id: string, checked: boolean, shiftKey: boolean) => {
    const anchorId = anchorRef.current;
    setPicked((prev) =>
      updateProxyPoolSelection(visible, prev, { id, checked, shiftKey, anchorId }),
    );
    anchorRef.current = id;
  };
  const toggleAll = () => {
    setPicked(all ? [] : visibleIds);
    anchorRef.current = null;
  };

  return (
    <div className="mx-auto max-w-4xl space-y-8 px-4 py-6 md:px-8 md:py-8">
      <header>
        <h1 className="font-display text-3xl tracking-tight">Proxy Pools</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-text-muted">
          {api.pools ? (
            <Sentence
              text={failing ? SUMMARY_WITH_UNREACHABLE : SUMMARY}
              values={{ active, total: list.length, connections: bound, unreachable: failing }}
              marks={{ b: (text) => <b className="font-medium text-text">{text}</b> }}
            />
          ) : (
            "Loading proxy pools…"
          )}
        </p>
      </header>

      {!api.pools ? null : list.length === 0 ? (
        <EmptyState
          variant="empty"
          icon="lan"
          title="No proxy pools yet"
          action={<AddButton onClick={onAdd}>Add proxy pool</AddButton>}
        >
          Add one, then assign it to connections.
        </EmptyState>
      ) : (
        <>
          <StatGrid
            items={[
              { label: "Pools", value: list.length },
              { label: "Active", value: active },
              { label: "Unreachable", value: failing, tone: failing ? "danger" : undefined },
              { label: "Bound connections", value: bound },
            ]}
          />

          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Eyebrow>
                {selected.length
                  ? `${selected.length} selected`
                  : filter === "all"
                    ? "All pools"
                    : "Visible pools"}
              </Eyebrow>
              <div className="ms-auto flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  icon="health_and_safety"
                  loading={!!api.health}
                  disabled={busy || targets.length === 0}
                  onClick={() => void api.healthCheck(targets)}
                >
                  {api.health
                    ? `Checking ${api.health.current}/${api.health.total}`
                    : selected.length
                      ? "Health check selected"
                      : filter === "all"
                        ? "Health check all"
                        : "Health check visible"}
                </Button>
                {selected.length > 0 && (
                  <>
                    <Button
                      variant="secondary"
                      icon="toggle_on"
                      disabled={busy}
                      onClick={() => void api.bulkSetActive(selected, true)}
                    >
                      Activate
                    </Button>
                    <Button
                      variant="secondary"
                      icon="toggle_off"
                      disabled={busy}
                      onClick={() => void api.bulkSetActive(selected, false)}
                    >
                      Deactivate
                    </Button>
                    <Button
                      variant="dangerTonal"
                      icon="delete"
                      disabled={busy}
                      onClick={() =>
                        api.bulkDelete(selected, clear, (ids) =>
                          getVisibleProxyPoolSelection(visibleRef.current, ids),
                        )
                      }
                    >
                      Delete
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={clear}>
                      Clear
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Segmented
                label="Show proxy pools"
                value={filter}
                onChange={showOnly}
                options={FILTERS}
                className="w-full sm:w-64"
              />
              <span className="text-[12px] tabular-nums text-text-muted">
                <Sentence
                  text="Showing {count}<hint> · Shift+click to select a range</hint>"
                  values={{ count: visible.length }}
                  marks={{ hint: (text) => <span className="hidden md:inline">{text}</span> }}
                />
              </span>
            </div>
            <Panel className="divide-y divide-border">
              {visible.length === 0 ? (
                <EmptyState
                  variant="filtered"
                  title={`No ${filter} proxy pools`}
                  action={
                    <Button variant="tonal" disabled={busy} onClick={() => showOnly("all")}>
                      Clear filter
                    </Button>
                  }
                >
                  {`Showing ${filter} pools only.`}
                </EmptyState>
              ) : (
                <>
                  <Checkbox
                    className="flex gap-3 px-4 py-2 text-[11px] uppercase tracking-wider text-text-subtle"
                    checked={all}
                    disabled={busy}
                    onChange={toggleAll}
                    label={
                      filter === "all"
                        ? all
                          ? "Unselect all"
                          : "Select all"
                        : all
                          ? "Unselect visible"
                          : "Select all visible"
                    }
                  />
                  {visible.map((p) => (
                    <PoolLine
                      key={p.id}
                      pool={p}
                      checked={selected.includes(p.id)}
                      disabled={busy}
                      onCheck={(checked, shiftKey) => toggle(p.id, checked, shiftKey)}
                      onOpen={() => onOpen(p.id)}
                    />
                  ))}
                </>
              )}
            </Panel>
          </section>
        </>
      )}
    </div>
  );
}

function PoolLine({
  pool: p,
  checked,
  disabled,
  onCheck,
  onOpen,
}: {
  pool: ProxyPool;
  checked: boolean;
  disabled?: boolean;
  onCheck: (checked: boolean, shiftKey: boolean) => void;
  onOpen: () => void;
}) {
  const status = poolStatus(p);
  return (
    <div className={cn("flex items-center gap-3 px-4 py-2.5", checked && "bg-accent-soft")}>
      <Checkbox
        aria-label={`Select ${p.name}`}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onCheck(e.target.checked, (e.nativeEvent as MouseEvent).shiftKey === true)}
      />
      <StatusDot status={status} />
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 text-start max-lg:min-h-(--target-touch)"
      >
        <span className="block truncate text-[13px] hover:underline">{p.name}</span>
        <span className="block truncate font-mono text-[11px] text-text-muted">{p.proxyUrl}</span>
      </button>
      {p.type && p.type !== "http" && (
        <Tag className="hidden sm:inline-flex">{RELAY_LABEL[p.type]}</Tag>
      )}
      <Tag>{p.boundConnectionCount || 0} bound</Tag>
    </div>
  );
}
