import type { ReactNode } from "react";
import { cn } from "./cn";
import { Icon } from "./Icon";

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

interface TagRemoval {
  label: string;
  onClick: () => void;
}

function RemoveButton({ label, onClick }: TagRemoval) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="ui-control grid size-(--space-16) shrink-0 place-items-center rounded-pill"
    >
      <span
        aria-hidden
        data-hit-area
        className="absolute -end-(--space-4) top-1/2 size-(--cf-target) -translate-y-1/2"
      />
      <Icon name="close" size={16} />
    </button>
  );
}

interface TagLook {
  tone?: keyof typeof TONES;
  mono?: boolean;
  className?: string;
  title?: string;
}

interface FixedContent {
  children: ReactNode;
  name?: never;
  icon?: never;
  remove?: never;
}

interface ShortenedName {
  name: string;
  icon?: string;
  remove?: TagRemoval;
  children?: never;
}

export function Tag({
  tone = "neutral",
  mono,
  className,
  name,
  title = name,
  icon,
  remove,
  children,
}: TagLook & (FixedContent | ShortenedName)) {
  const tag = (
    <span
      title={title}
      className={cn(
        "cf-tag inline-flex shrink-0 items-center gap-(--space-4) whitespace-nowrap rounded-tag bg-surface-2 px-(--space-8) py-(--space-2) text-label-small",
        mono && "font-mono tabular-nums",
        TONES[tone],
        name !== undefined && "min-w-0 max-w-full shrink",
        remove && "pe-(--space-4)",
        className,
      )}
    >
      {icon && <Icon name={icon} size={13} />}
      {name !== undefined && <span className="truncate">{name}</span>}
      {children}
      {remove && <RemoveButton {...remove} />}
    </span>
  );
  if (!remove) return tag;
  return (
    <span className="inline-flex min-h-(--cf-target) min-w-(--cf-target) max-w-full items-center justify-end">
      {tag}
    </span>
  );
}
