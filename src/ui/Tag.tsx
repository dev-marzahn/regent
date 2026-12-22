import type { ReactNode } from "react";
import { cn } from "./cn";

const TONES = {
  neutral: "text-text-muted",
  accent: "text-accent-text",
  success: "text-success-text",
  warning: "text-warning-text",
  danger: "text-danger-text",
  info: "text-info-text",
  paused: "text-paused-text",
  "solid-danger": "bg-danger text-on-danger",
};

export function Tag({
  tone = "neutral",
  mono,
  children,
  className,
  title,
}: {
  tone?: keyof typeof TONES;
  mono?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "cf-tag inline-flex shrink-0 items-center gap-(--space-4) whitespace-nowrap rounded-tag bg-surface-2 px-(--space-8) py-(--space-2) text-label-small",
        mono && "font-mono tabular-nums",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
