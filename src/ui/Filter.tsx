"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { guardActivation, guardKeyActivation } from "./activation";
import { HitArea } from "./HitArea";
import { cn } from "./cn";
import { Icon } from "./Icon";

const CHIP =
  "ui-control inline-flex max-w-full shrink-0 items-center gap-(--space-6) whitespace-nowrap rounded-brand border-[length:var(--hairline)] text-label-large [--ui-layer-inset:calc(var(--hairline)*-1)] h-fit min-h-(--control-xs) px-(--space-12)";
const ON = "ui-disabled-contained border-transparent bg-accent-soft text-accent-text";
const OFF = "ui-disabled-outlined border-border-strong bg-transparent text-text-muted";
const ARROW =
  "transition-[rotate] duration-(--motion-spatial-fast-duration) ease-spatial-fast motion-reduce:[transition:none]";

type FilterChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "value"> & {
  label: string;
  value?: string;
  mono?: boolean;
  icon?: string;
} & (
    | { onClear: () => void; onClick?: never; picker?: never; expanded?: never; selected?: never }
    | { picker: true; expanded?: boolean; selected?: boolean; onClear?: never }
    | { picker?: false; expanded?: never; selected?: boolean; onClear?: never }
  );

export function FilterChip({
  label,
  value,
  mono,
  onClear,
  icon,
  selected,
  picker,
  expanded,
  className,
  title,
  onClick,
  onKeyDown,
  ...rest
}: FilterChipProps) {
  const on = onClear ? true : (selected ?? Boolean(value));
  return (
    <button
      type="button"
      aria-pressed={!picker && !onClear ? on : undefined}
      aria-haspopup={picker ? "listbox" : undefined}
      aria-expanded={picker ? Boolean(expanded) : undefined}
      {...rest}
      title={title ?? (onClear ? `Stop filtering by ${label.toLowerCase()}` : undefined)}
      onClick={guardActivation(onClear ? () => onClear() : onClick)}
      onKeyDown={guardKeyActivation(onKeyDown)}
      className={cn(CHIP, on ? ON : OFF, className)}
    >
      <HitArea />
      {icon && <Icon name={icon} size={16} filled={on} />}
      <span className={cn(onClear && "text-text-muted")}>{label}</span>
      {value && <span className={cn("min-w-0 truncate", mono && "font-mono")}>{value}</span>}
      {picker && (
        <Icon name="expand_more" size={16} className={cn(ARROW, expanded && "rotate-180")} />
      )}
      {onClear && <Icon name="close" size={16} />}
    </button>
  );
}

export function FilterRow({
  selected,
  onToggle,
  title,
  children,
}: {
  selected: boolean;
  onToggle: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={title}
      aria-pressed={selected}
      className={cn(
        "col-span-full -mx-1 grid min-h-(--ui-target) grid-cols-subgrid items-center rounded px-1 py-1 text-start hover:bg-surface-2",
        selected && "bg-accent-soft ring-1 ring-inset ring-accent-ring",
      )}
    >
      {children}
    </button>
  );
}
