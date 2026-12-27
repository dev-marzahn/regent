"use client";

import Link from "next/link";
import { useState, type ComponentProps, type HTMLAttributes, type ReactNode } from "react";
import { HitArea } from "./HitArea";
import { cn } from "./cn";
import { Icon } from "./Icon";

const SURFACE = "rounded-brand-lg border border-border bg-surface shadow-soft";
const LAYER_ON_EDGE = "ui-control [--ui-layer-inset:calc(var(--hairline)*-1)]";

export function Panel({
  className,
  interactive,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return <div className={cn(SURFACE, interactive && LAYER_ON_EDGE, className)} {...rest} />;
}

export function LinkedPanel({ className, children, ...rest }: ComponentProps<typeof Link>) {
  return (
    <Link
      className={cn(SURFACE, LAYER_ON_EDGE, "flex items-center gap-(--space-16)", className)}
      {...rest}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <Icon name="chevron_right" size={16} className="shrink-0 text-text-muted" />
    </Link>
  );
}

export function ExpandablePanel({
  title,
  defaultOpen = false,
  children,
  className,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={cn(SURFACE, "grid p-(--space-8)", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="ui-control flex min-h-(--control-s) items-center justify-between gap-(--space-16) rounded-small px-(--space-12) text-start"
      >
        <HitArea />
        <span className="text-title-medium text-text">{title}</span>
        <Icon name="expand_more" size={16} className="cf-turn text-text-muted" />
      </button>
      <div className="cf-reveal" data-open={open} inert={!open}>
        <div>
          <div className="px-(--space-12) py-(--space-8) lg:pt-(--space-4)">{children}</div>
        </div>
      </div>
    </section>
  );
}

export function SectionTitle({
  icon,
  title,
  count,
  tone,
  action,
  className,
}: {
  icon?: string;
  title: ReactNode;
  count?: number;
  tone?: "danger";
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-(--space-8)", className)}>
      <h2
        className={cn(
          "flex items-center gap-(--space-8) text-title-large",
          tone === "danger" && "text-danger-text",
        )}
      >
        {icon && <Icon name={icon} size={24} />}
        {title}
        {count != null && <span className="text-body-medium text-text-subtle">{count}</span>}
      </h2>
      {action && <div className="ms-auto">{action}</div>}
    </div>
  );
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("text-label-medium text-text-muted", className)}>{children}</div>;
}

export function ListMessage({ children }: { children: ReactNode }) {
  return (
    <p
      data-list-message
      className="cf-fade px-(--space-16) py-(--space-24) text-center text-body-medium text-text-muted"
    >
      {children}
    </p>
  );
}

export function NoMatches({ query }: { query: string }) {
  return <ListMessage>Nothing matches “{query}”.</ListMessage>;
}

const EMPTY_ICON = { empty: "inbox", filtered: "filter_list", failed: "error" } as const;

type EmptyStateProps = { icon?: string; action?: ReactNode; className?: string } & (
  | { variant: keyof typeof EMPTY_ICON; title: ReactNode; children?: ReactNode }
  | { variant?: never; title?: never; children: ReactNode }
);

export function EmptyState({ icon, variant, title, children, action, className }: EmptyStateProps) {
  if (variant) {
    return (
      <div
        className={cn(
          "cf-fade grid justify-items-center gap-(--space-8) px-(--space-16) py-(--space-24) text-center",
          className,
        )}
      >
        <Icon
          name={icon ?? EMPTY_ICON[variant]}
          size={24}
          className={variant === "failed" ? "text-danger-text" : "text-text-muted"}
        />
        <h3 className="text-title-medium text-text">{title}</h3>
        {children && <p className="text-body-medium text-text-muted">{children}</p>}
        {action && <div className="mt-(--space-8) flex w-full justify-center">{action}</div>}
      </div>
    );
  }
  return (
    <div
      className={cn(
        "cf-fade flex items-center gap-(--space-12) rounded-brand border border-dashed border-border-strong px-(--space-16) py-(--space-24) text-text-muted dark:border-border",
        className,
      )}
    >
      {icon && <Icon name={icon} size={22} className="text-text-subtle" />}
      <div className="flex-1 text-body-medium">{children}</div>
      {action}
    </div>
  );
}
