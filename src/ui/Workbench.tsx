"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BackButton } from "./Button";
import { cn } from "./cn";
import { BeforeChange, captureLeaving, fadeInAfterLeaving, isShown, slide } from "./contentMotion";
import { isRightToLeft } from "./direction";
import { Icon } from "./Icon";
import { Kbd } from "./Field";
import { captureListChange, scrollToPlace } from "./listMotion";
import { ListRow } from "./ListRow";
import { FlashesByRow } from "./live/LiveHighlight";
import { prefersReducedMotion } from "./live/motion";
import type { Flash } from "./live/useFlashOnChange";
import { ReturnFocusToList } from "./ReturnFocusToList";

const BEFORE_OVERVIEW = -2;

function changingPane(list: HTMLElement | null, selected: string | null) {
  const detail = list?.parentElement?.querySelector<HTMLElement>(":scope > [data-detail-pane]");
  if (!list || !detail) return null;
  const rows = [...list.querySelectorAll<HTMLElement>("[data-id]")];
  const pane = isShown(detail) ? detail : list;
  return {
    pane,
    besideList: pane === detail && isShown(list),
    place: pane === detail ? rows.findIndex((row) => row.dataset.id === selected) : BEFORE_OVERVIEW,
  };
}

function captureDetailChange(
  list: HTMLElement | null,
  previous: string | null,
  current: string | null,
) {
  const from = changingPane(list, previous);
  if (!list || !from) return null;
  const leave = captureLeaving(from.pane);
  return () => {
    const to = changingPane(list, current);
    if (!to || (to.pane === from.pane && previous === current)) return;
    const forward = to.place >= from.place;
    const ahead = to.besideList ? "0 var(--space-24)" : "var(--space-32) 0";
    const behind = to.besideList ? "0 calc(var(--space-24) * -1)" : "calc(var(--space-32) * -1) 0";
    const entersAhead = to.besideList ? forward : forward !== isRightToLeft(to.pane);
    leave(entersAhead ? behind : ahead);
    slide(to.pane, entersAhead ? ahead : behind, "0 0", "spatial-default");
    fadeInAfterLeaving(to.pane);
  };
}

export function WorkbenchList({
  label,
  selected,
  detailOpen = !!selected,
  loading,
  header,
  hints,
  children,
}: {
  label: string;
  selected: string | null;
  detailOpen?: boolean;
  loading: boolean;
  header: ReactNode;
  hints?: [key: string, label: string][];
  children: ReactNode;
}) {
  const labelId = useId();
  const listRef = useRef<HTMLElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const [flashes] = useState(() => new Map<string, Flash>());
  useEffect(() => {
    if (!selected || loading) return;
    const row = rowsRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selected)}"]`);
    if (row) scrollToPlace(row, prefersReducedMotion() ? "instant" : "smooth");
  }, [selected, loading]);

  return (
    <section
      ref={listRef}
      tabIndex={-1}
      aria-labelledby={labelId}
      className={cn(
        "flex w-full shrink-0 flex-col border-border bg-pane -outline-offset-(--focus-width) outline-accent focus-visible:outline-(length:--focus-width) md:w-(--list-pane) md:border-e",
        detailOpen && "hidden md:flex",
      )}
    >
      <span id={labelId} hidden>
        {label}
      </span>
      <ReturnFocusToList listRef={listRef} selected={selected} />
      <BeforeChange
        of={{ detailOpen, selected, loading }}
        capture={(from, to) => {
          const arrivesWithList = from.loading && !to.loading;
          if (arrivesWithList) return null;
          return captureDetailChange(listRef.current, from.selected, to.selected);
        }}
      />
      <BeforeChange
        of={{ children, loading }}
        capture={(from, to) =>
          from.loading || to.loading
            ? null
            : captureListChange(rowsRef.current, backdropRef.current)
        }
      />
      <div className="space-y-2 p-(--gutter-list-header)">{header}</div>
      <div className="relative isolate flex min-h-0 flex-1 flex-col">
        <div
          ref={backdropRef}
          inert
          className="ui-list-leaving absolute inset-0 -z-1 overflow-hidden"
        />
        <div
          ref={rowsRef}
          className="ui-workbench-rows min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:pb-6"
        >
          <FlashesByRow value={flashes}>{children}</FlashesByRow>
        </div>
      </div>
      {hints && hints.length > 0 && (
        <div className="text-label-small hidden gap-3 border-t border-border px-3 py-2 text-text-subtle md:flex">
          {hints.map(([key, label]) => (
            <span key={key}>
              <Kbd>{key}</Kbd> {label}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

export function WorkbenchDetail({
  detailOpen,
  backLabel,
  onBack,
  children,
}: {
  detailOpen: boolean;
  backLabel: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <main
      data-detail-pane
      className={cn(
        "@container/detail-pane min-w-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]",
        !detailOpen && "hidden md:block",
      )}
    >
      {detailOpen && (
        <div className="px-2 pt-2 md:hidden">
          <BackButton destination={backLabel} onClick={onBack} />
        </div>
      )}
      {children}
    </main>
  );
}

export function WorkbenchOverviewRow({
  icon,
  subtitle,
  onClick,
}: {
  icon: string;
  subtitle: string;
  onClick: () => void;
}) {
  return (
    <ListRow
      className="mb-3 md:hidden"
      onClick={onClick}
      leading={<Icon name={icon} size={20} className="text-text-muted" />}
      title="Overview"
      subtitle={subtitle}
      trailing={<Icon name="chevron_right" size={16} className="text-text-subtle" />}
    />
  );
}
