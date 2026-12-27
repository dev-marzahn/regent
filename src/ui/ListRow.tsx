"use client";

import { Children, useId, type ReactNode } from "react";
import { AddButton } from "./Button";
import { cn } from "./cn";
import { LiveHighlight } from "./live/LiveHighlight";

export function ListRow({
  leading,
  title,
  subtitle,
  trailing,
  active,
  disabled,
  onClick,
  version,
  id,
  className,
}: {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  version?: unknown;
  id?: string;
  className?: string;
}) {
  return (
    <button
      key={id}
      type="button"
      data-id={id}
      disabled={disabled}
      onClick={onClick}
      aria-current={active || undefined}
      className={cn("ui-control ui-list-row", className)}
    >
      <span aria-hidden className="ui-list-mark" />
      <LiveHighlight value={version} rowId={id} />
      {leading}
      <span className="min-w-0 flex-1">
        <span className="ui-cut-line text-title-medium block truncate">{title}</span>
        {subtitle && (
          <span className="ui-cut-line text-body-medium block truncate text-text-muted">
            {subtitle}
          </span>
        )}
      </span>
      {trailing}
    </button>
  );
}

export function ListGroup({
  title,
  count,
  tone,
  children,
}: {
  title: string;
  count?: number | string;
  tone?: "danger";
  children: ReactNode;
}) {
  const labelId = useId();
  if (Children.toArray(children).length === 0) return null;
  return (
    <section className="ui-list-group" aria-labelledby={labelId}>
      <h3
        id={labelId}
        className={cn(
          "text-label-medium px-(--gutter-list-header) pb-1",
          tone === "danger" ? "text-danger-text" : "text-text-muted",
        )}
      >
        {title} {count != null && <span className="font-normal">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

export function ListAddRow({
  onClick,
  disabled,
  className,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <AddButton
      size="m"
      onClick={onClick}
      disabled={disabled}
      className={cn("ui-list-add flex", className)}
    >
      {children}
    </AddButton>
  );
}
