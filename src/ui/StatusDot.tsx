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
    <span className={cn("relative inline-flex size-1.5 shrink-0", className)}>
      <span
        aria-hidden="true"
        data-halo={live ? "on" : "off"}
        className={cn("absolute -inset-1 rounded-full status-fade", STATUS[status].halo)}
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
