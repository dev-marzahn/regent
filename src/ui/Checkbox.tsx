"use client";

import type { InputHTMLAttributes, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { guardActivation, guardKeyActivation } from "./activation";
import { cn } from "./cn";
import { Icon } from "./Icon";

const ROOT =
  "group relative inline-flex shrink-0 cursor-pointer items-center gap-(--space-8) [--target:var(--target-touch)] lg:[--target:var(--target-dense)]";
const BOX =
  "ui-control ui-no-state-layer inline-grid size-(--choice-size) shrink-0 place-items-center rounded-tag border-[length:var(--focus-width)] [--ui-layer-inset:calc(var(--focus-width)*-1)] has-[:disabled]:[--mark-on:var(--text)] has-[:disabled]:[--mark-off:var(--text)] has-[:disabled]:[--mark-content:var(--surface)] has-[:disabled]:bg-transparent has-[:disabled]:has-[:checked]:bg-(--mark-on)";
const HALO =
  "pointer-events-none absolute -z-10 size-(--target) rounded-full opacity-0 transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:[transition:none] group-hover:opacity-(--state-layer-hover) group-data-[hover]:opacity-(--state-layer-hover) peer-focus-visible:opacity-(--state-layer-focus) group-data-[focus]:opacity-(--state-layer-focus) group-active:opacity-(--state-layer-pressed) group-data-[pressed]:opacity-(--state-layer-pressed) peer-disabled:opacity-0 peer-aria-disabled:opacity-0";
const GLYPH =
  "text-(--mark-content) motion-reduce:[transition:none] [transition:scale_var(--motion-spatial-fast-duration)_var(--motion-spatial-fast-easing),opacity_var(--motion-effects-fast-duration)_var(--motion-effects-fast-easing)]";
const MARK = {
  valid:
    "[--mark-on:var(--accent)] [--mark-off:var(--text-muted)] [--mark-layer:var(--text)] [--mark-content:var(--accent-fg)]",
  invalid:
    "[--mark-on:var(--danger)] [--mark-off:var(--danger-text)] [--mark-layer:var(--danger-text)] [--mark-content:var(--on-danger)]",
};

export function Checkbox({
  label,
  className,
  indeterminate,
  invalid,
  disabled,
  onClick,
  onKeyDown,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  label?: ReactNode;
  indeterminate?: boolean;
  invalid?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const mixed = Boolean(indeterminate);
  const bad = Boolean(invalid || rest["aria-invalid"] === true || rest["aria-invalid"] === "true");
  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label
      className={cn(
        ROOT,
        bad ? MARK.invalid : MARK.valid,
        label == null ? "size-(--choice-size) justify-center" : "min-h-(--target)",
        disabled && "cursor-default",
        className,
      )}
    >
      {label == null && (
        <span
          aria-hidden
          className="absolute -inset-[calc((var(--target)-var(--choice-size))/2)]"
        />
      )}
      <span
        className={cn(
          BOX,
          mixed
            ? "border-(--mark-on) bg-(--mark-on) has-[:disabled]:bg-(--mark-on)"
            : "border-(--mark-off) bg-surface-2 has-[:checked]:border-(--mark-on) has-[:checked]:bg-(--mark-on)",
        )}
      >
        <input
          ref={inputRef}
          type="checkbox"
          disabled={disabled}
          aria-invalid={bad || undefined}
          onClick={guardActivation(onClick)}
          onKeyDown={guardKeyActivation(onKeyDown)}
          className="peer sr-only"
          {...rest}
        />
        <span
          aria-hidden
          className={cn(
            HALO,
            mixed ? "bg-(--mark-on)" : "bg-(--mark-layer) peer-checked:bg-(--mark-on)",
          )}
        />
        <Icon
          name={mixed ? "remove" : "check"}
          size={14}
          className={cn(
            GLYPH,
            mixed
              ? "scale-100 opacity-100"
              : "scale-0 opacity-0 peer-checked:scale-100 peer-checked:opacity-100",
          )}
        />
      </span>
      {label != null && (
        <span className={cn(disabled && "opacity-(--disabled-alpha)")}>{label}</span>
      )}
    </label>
  );
}
