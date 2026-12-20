import { cn } from "./cn";
import { STATUS, type Status } from "./status";

export function StatusDot({
  status,
  live,
  className,
}: {
  status: Status;
  live?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("relative inline-flex size-[var(--space-8)] shrink-0", className)}>
      <span
        aria-hidden="true"
        data-halo={live ? "on" : "off"}
        className={cn(
          "absolute top-1/2 left-1/2 size-[var(--space-14)] -translate-x-1/2 -translate-y-1/2 rounded-full status-fade",
          STATUS[status].halo,
        )}
      />
      <span
        className={cn(
          "relative inline-flex size-full rounded-full status-fade",
          STATUS[status].dot,
        )}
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
        "inline-flex items-center gap-1.5 text-xs status-fade",
        STATUS[status].text,
        className,
      )}
    >
      <StatusDot status={status} />
      {label ?? STATUS[status].label}
    </span>
  );
}
