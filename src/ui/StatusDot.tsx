import type { ReactNode } from "react";
import { cn } from "./cn";
import { STATUS, type Status } from "./status";

export function StatusDot({ status, className }: { status: Status; className?: string }) {
  return (
    <span
      className={cn(
        "relative inline-grid size-(--space-14) shrink-0 place-items-center",
        className,
      )}
    >
      <span
        aria-hidden="true"
        data-halo={status === "none" ? "off" : "on"}
        className={cn(
          "absolute top-1/2 left-1/2 size-[var(--space-14)] -translate-x-1/2 -translate-y-1/2 rounded-full status-fade",
          STATUS[status].halo,
        )}
      />
      <span
        className={cn("relative size-(--space-8) rounded-full status-fade", STATUS[status].dot)}
      />
    </span>
  );
}

/** Dot + label, colored by status. */
export function StatusLabel({
  status,
  label,
  className,
}: {
  status: Status;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-body-medium status-fade",
        STATUS[status].text,
        className,
      )}
    >
      <StatusDot status={status} />
      {label ?? STATUS[status].label}
    </span>
  );
}

export function RunningLine({ verb, children }: { verb: ReactNode; children?: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 text-body-medium text-text-muted">
      <StatusDot status="pending" />
      <span>
        <span className="text-accent-text">{verb}</span> {children}
      </span>
    </p>
  );
}
