"use client";

import { useState, type ReactNode } from "react";
import { IconButton } from "./Button";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { Panel } from "./Panel";
import { Skeleton } from "./Skeleton";

const rowClass = (stack?: boolean) =>
  cn(
    "flex min-h-(--cf-target) flex-col gap-x-(--space-16) gap-y-(--space-8) py-(--space-12)",
    !stack && "sm:flex-row sm:items-center sm:justify-between",
  );

export function SettingRow({
  title,
  hint,
  children,
  stack,
}: {
  title: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
}) {
  return (
    <div className={rowClass(stack)}>
      <div className="min-w-0 sm:max-w-md">
        <div className="text-title-medium text-text">{title}</div>
        {hint && <div className="mt-(--space-2) text-body-medium text-text-muted">{hint}</div>}
      </div>
      {children && <div className={cn("min-w-0", !stack && "sm:shrink-0")}>{children}</div>}
    </div>
  );
}

export function SettingsSection({
  id,
  icon,
  title,
  children,
}: {
  id: string;
  icon?: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-6">
      <h2 className="mb-(--space-8) flex items-center gap-(--space-8) px-(--space-16) text-title-large">
        {icon && <Icon name={icon} size={20} className="text-text-muted" />}
        {title}
      </h2>
      <Panel className="divide-y divide-border-subtle px-(--space-16)">{children}</Panel>
    </section>
  );
}

export function SettingRowSkeleton({ stack }: { stack?: boolean }) {
  return (
    <div aria-hidden className={rowClass(stack)}>
      <div className="grid gap-(--space-2)">
        <Skeleton className="h-(--type-title-medium-touch-line-height) w-36 lg:h-(--type-title-medium-dense-line-height)" />
        <Skeleton className="h-(--type-body-medium-touch-line-height) w-56 lg:h-(--type-body-medium-dense-line-height)" />
      </div>
      <Skeleton className="h-(--switch-height) w-(--switch-width) rounded-pill" />
    </div>
  );
}

const NOTE_TONE = {
  neutral: { icon: "info", mark: "text-text-muted", box: "" },
  success: { icon: "check_circle", mark: "text-success-text", box: "" },
  warning: { icon: "warning", mark: "text-warning-text", box: "" },
  info: { icon: "info", mark: "text-info-text", box: "" },
  danger: {
    icon: "error",
    mark: "text-danger-text",
    box: "border border-danger-border bg-danger-soft px-(--space-12)",
  },
} as const;

type NoteTone = keyof typeof NOTE_TONE;

export function Note({
  tone,
  children,
  open = true,
  action,
  onDismiss,
  className,
}: {
  tone: NoteTone;
  children: ReactNode;
  open?: boolean;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const { icon, mark, box } = NOTE_TONE[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      data-open={open}
      className={cn(
        "cf-note gap-(--space-8) rounded-brand py-(--space-4) text-body-medium text-text",
        action || onDismiss ? "items-center" : "items-start",
        box,
        className,
      )}
    >
      <Icon name={icon} size={18} filled className={cn("shrink-0", mark)} />
      <p className="min-w-0 flex-1">{children}</p>
      {action}
      {onDismiss && (
        <IconButton icon="close" label="Dismiss" size="sm" width="narrow" onClick={onDismiss} />
      )}
    </div>
  );
}

export type Result = { tone: NoteTone; text: string };

export function ResultNote({
  result,
  onDismiss,
  className,
}: {
  result: Result | null;
  onDismiss?: () => void;
  className?: string;
}) {
  const [shown, setShown] = useState(result);
  if (result && (result.tone !== shown?.tone || result.text !== shown.text)) setShown(result);
  if (!shown) return null;
  return (
    <Note tone={shown.tone} open={result !== null} onDismiss={onDismiss} className={className}>
      {shown.text}
    </Note>
  );
}
