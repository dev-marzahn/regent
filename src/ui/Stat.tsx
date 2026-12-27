"use client";

import type { ReactNode } from "react";
import { HitArea } from "./HitArea";
import { cn } from "./cn";
import { LiveNumber } from "./live/LiveNumber";
import { StatusDot } from "./StatusDot";

export interface StatItem {
  label: string;
  value: StatValue;
  sub?: ReactNode;
  tone?: "danger";
}

type StatValue = number | string | null | undefined;

const isMissing = (value: StatValue) => value == null || value === "";

function Value({ value }: { value: StatValue }) {
  if (isMissing(value))
    return (
      <>
        <span aria-hidden="true">—</span>
        <span className="sr-only">Not available</span>
      </>
    );
  return typeof value === "number" ? <LiveNumber value={value} /> : value;
}

/** Large KPI grid (overview pages). Numbers animate when they change. */
export function StatGrid({
  items,
  className,
  compactOnMobile = false,
}: {
  items: StatItem[];
  className?: string;
  /** Below md: four dense columns with smaller values (for drawers and narrow panels). */
  compactOnMobile?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border",
        items.length % 4 === 0 && "xl:grid-cols-4",
        items.length % 3 === 0 && "sm:grid-cols-3",
        compactOnMobile && "max-md:grid-cols-4 max-md:rounded-xl",
        className,
      )}
    >
      {items.map((s) => (
        <div
          key={s.label}
          className={cn("relative min-w-0 bg-surface p-5", compactOnMobile && "max-md:p-2.5")}
        >
          <div className="text-label-small text-text-muted">{s.label}</div>
          <div
            className={cn(
              "mt-1 text-headline-large tabular-nums",
              compactOnMobile && "max-md:mt-0.5 max-md:truncate max-md:text-title-medium",
              s.tone === "danger" && Number(s.value) > 0 && "text-danger-text",
            )}
          >
            <Value value={s.value} />
          </div>
          {s.sub && (
            <div
              className={cn(
                "text-body-medium text-text-muted",
                compactOnMobile && "max-md:truncate max-md:text-label-small",
              )}
            >
              {s.sub}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** Inline KPI for the top bar strip: **12** live */
export function InlineStat({
  value,
  label,
  tone,
  onClick,
}: {
  value: StatValue;
  label: ReactNode;
  tone?: "danger" | "success";
  onClick?: () => void;
}) {
  const alert = tone === "danger" && Number(value) > 0;
  const body = (
    <>
      {tone && !isMissing(value) && <StatusDot status={alert ? "error" : "ok"} />}
      <span>
        <b
          className={cn(
            "text-label-large tabular-nums text-text after:inline-block after:w-(--space-6)",
            alert && "text-danger-text",
          )}
        >
          <bdi dir="ltr">
            <Value value={value} />
          </bdi>
        </b>
        {label}
      </span>
    </>
  );
  const cls = "flex items-center gap-1.5 whitespace-nowrap text-body-medium text-text-muted";
  return onClick ? (
    <button type="button" onClick={onClick} className={cn(cls, "ui-control rounded-small")}>
      {body}
      <HitArea />
    </button>
  ) : (
    <span className={cls}>{body}</span>
  );
}
