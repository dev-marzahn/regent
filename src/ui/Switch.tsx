"use client";

import { guardActivation, guardKeyActivation } from "./activation";
import { cn } from "./cn";

const TRACK =
  "ui-control ui-no-state-layer group inline-flex h-(--switch-height) w-(--switch-width) shrink-0 items-center rounded-full border-[length:var(--focus-width)] [--target:var(--target-touch)] lg:[--target:var(--target-dense)] [--ui-layer-inset:calc(var(--focus-width)*-1)] [--direction:1] rtl:[--direction:-1]";
const HALO =
  "pointer-events-none absolute size-(--target) rounded-full opacity-0 transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:[transition:none] group-hover:opacity-(--state-layer-hover) group-data-[hover]:opacity-(--state-layer-hover) group-focus-visible:opacity-(--state-layer-focus) group-data-[focus]:opacity-(--state-layer-focus) group-active:opacity-(--state-layer-pressed) group-data-[pressed]:opacity-(--state-layer-pressed) group-disabled:opacity-0 group-aria-disabled:opacity-0";
const THUMB =
  "relative block rounded-full motion-reduce:[transition:none] [transition:width_var(--motion-spatial-fast-duration)_var(--motion-spatial-fast-easing),height_var(--motion-spatial-fast-duration)_var(--motion-spatial-fast-easing),background-color_var(--motion-effects-fast-duration)_var(--motion-effects-fast-easing)] group-enabled:group-active:size-(--switch-thumb-pressed) group-enabled:group-data-[pressed]:size-(--switch-thumb-pressed)";

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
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
        checked
          ? "ui-disabled-contained border-accent bg-accent"
          : "ui-disabled-text border-text-subtle bg-surface-2 [--ui-disabled-border:currentColor]",
        className,
      )}
    >
      <span
        aria-hidden
        className="absolute -inset-x-[max(0px,calc((var(--target)-var(--switch-width))/2))] -inset-y-[max(0px,calc((var(--target)-var(--switch-height))/2))]"
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 start-0 grid aspect-square place-items-center transition-[translate] duration-(--motion-spatial-fast-duration) ease-spatial-fast motion-reduce:[transition:none]",
          checked &&
            "translate-x-[calc((var(--switch-width)-var(--switch-height))*var(--direction))]",
        )}
      >
        <span className={cn(HALO, checked ? "bg-accent" : "bg-text")} />
        <span
          className={cn(
            THUMB,
            checked
              ? "size-(--switch-thumb-on) bg-accent-fg group-disabled:bg-surface"
              : "size-(--switch-thumb-off) bg-text-subtle group-disabled:bg-current",
          )}
        />
      </span>
    </button>
  );
}
