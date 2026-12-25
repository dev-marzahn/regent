"use client";

import type { ReactNode } from "react";
import { guardActivation, guardKeyActivation } from "./activation";
import { cn } from "./cn";

const TRACK =
  "inline-flex h-(--switch-height) w-(--switch-width) shrink-0 items-center rounded-full border-[length:var(--focus-width)]";
const TRACK_ON = "border-accent bg-accent";
const TRACK_ON_DISABLED_IN_ROW =
  "group-disabled:border-transparent group-disabled:bg-(--ui-disabled-container)";
const TRACK_OFF = "border-text-subtle bg-surface-2";
const STANDALONE =
  "ui-control ui-no-state-layer group [--target:var(--target-touch)] lg:[--target:var(--target-dense)] [--ui-layer-inset:calc(var(--focus-width)*-1)]";
const HALO =
  "pointer-events-none absolute size-(--target) rounded-full opacity-0 transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:[transition:none] group-hover:opacity-(--state-layer-hover) group-data-[hover]:opacity-(--state-layer-hover) group-focus-visible:opacity-(--state-layer-focus) group-data-[focus]:opacity-(--state-layer-focus) group-active:opacity-(--state-layer-pressed) group-data-[pressed]:opacity-(--state-layer-pressed) group-disabled:opacity-0 group-aria-disabled:opacity-0";
const THUMB =
  "relative block rounded-full motion-reduce:[transition:none] [transition:width_var(--motion-spatial-fast-duration)_var(--motion-spatial-fast-easing),height_var(--motion-spatial-fast-duration)_var(--motion-spatial-fast-easing),background-color_var(--motion-effects-fast-duration)_var(--motion-effects-fast-easing)] group-enabled:group-active:size-(--switch-thumb-pressed) group-enabled:group-data-[pressed]:size-(--switch-thumb-pressed)";
const ROW =
  "ui-control group flex min-h-(--cf-target) items-center justify-end rounded-medium p-(--space-12) [--ui-layer-inset:var(--space-4)_0px]";

export interface SwitchState {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}

function SwitchThumb({
  checked,
  className,
  halo,
}: {
  checked: boolean;
  className?: string;
  halo?: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-y-0 start-0 grid aspect-square place-items-center transition-[translate] duration-(--motion-spatial-fast-duration) ease-spatial-fast motion-reduce:[transition:none] [--direction:1] rtl:[--direction:-1]",
        checked &&
          "translate-x-[calc((var(--switch-width)-var(--switch-height))*var(--direction))]",
      )}
    >
      {halo}
      <span
        className={cn(
          THUMB,
          checked
            ? "size-(--switch-thumb-on) bg-accent-fg group-disabled:bg-surface"
            : "size-(--switch-thumb-off) bg-text-subtle",
          className,
        )}
      />
    </span>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  className,
}: SwitchState & { label: string; className?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={guardActivation((e) => {
        e.preventDefault();
        e.stopPropagation();
        onChange(!checked);
      })}
      onKeyDown={guardKeyActivation()}
      className={cn(
        TRACK,
        STANDALONE,
        checked
          ? cn("ui-disabled-contained", TRACK_ON)
          : cn("ui-disabled-text [--ui-disabled-border:currentColor]", TRACK_OFF),
        className,
      )}
    >
      <span
        aria-hidden
        data-hit-area
        className="absolute -inset-x-[max(0px,calc((var(--target)-var(--switch-width))/2))] -inset-y-[max(0px,calc((var(--target)-var(--switch-height))/2))]"
      />
      <SwitchThumb
        checked={checked}
        className={checked ? undefined : "group-disabled:bg-current"}
        halo={<span className={cn(HALO, checked ? "bg-accent" : "bg-text")} />}
      />
    </button>
  );
}

export function RowSwitch({
  checked,
  onChange,
  disabled,
  labelledBy,
  describedBy,
  className,
}: SwitchState & { labelledBy: string; describedBy?: string; className?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(ROW, checked && "ui-disabled-text", className)}
    >
      <span
        aria-hidden
        className={cn(
          TRACK,
          "relative transition-colors duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:[transition:none]",
          checked ? cn(TRACK_ON, TRACK_ON_DISABLED_IN_ROW) : TRACK_OFF,
        )}
      >
        <SwitchThumb checked={checked} />
      </span>
    </button>
  );
}
