"use client";

import { HIT_AREA } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { Icon } from "@/ui/Icon";

// Shared (legacy-API) button rendered in the warm-workbench design.
// New code should use Button from "@/ui"; this keeps old call sites consistent.
const variants = {
  primary: "rounded-full bg-accent text-accent-fg shadow-warm hover:bg-accent-hover",
  secondary: "border border-border-strong bg-surface text-text hover:bg-surface-2 dark:border-border",
  outline: "border border-border-strong bg-transparent text-text hover:bg-surface-2 dark:border-border",
  ghost: "text-text-muted hover:bg-surface-2 hover:text-text",
  danger: "bg-danger text-white hover:bg-danger/90",
  success: "bg-success text-white hover:bg-success/90",
};

export default function Button({
  children,
  variant = "primary",
  icon,
  iconRight,
  disabled = false,
  loading = false,
  fullWidth = false,
  className,
  type = "button",
  ...props
}) {
  const glyph = (name, spin) => (
    <Icon name={name} size={18} className={spin ? "animate-spin" : undefined} />
  );
  const trailingName = loading ? "progress_activity" : icon || iconRight;
  const trailing = trailingName ? glyph(trailingName, loading) : null;
  // Primary is a pill ending in an icon chip (see docs/DESIGN.md).
  const pill = (variant === "primary" || !variants[variant]) && !!children;
  return (
    <button
      type={type}
      className={cn(
        "relative inline-flex h-(--button-s) shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-[13px] font-medium transition-colors",
        "focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50",
        variants[variant] || variants.primary,
        pill && "rounded-full !pe-1.5",
        fullWidth && "min-h-(--button-s) w-full shrink",
        className,
      )}
      disabled={disabled || loading}
      {...props}
    >
      <span aria-hidden data-hit-area className={HIT_AREA} />
      {/* Icons always sit after the label; primary carries one in a chip (arrow by default). */}
      {!children && trailing}
      {children}
      {children && pill && (
        <span aria-hidden className="inline-flex size-7 items-center justify-center rounded-full bg-accent-fg/20">
          {trailing ?? glyph("arrow_forward")}
        </span>
      )}
      {children && !pill && trailing}
    </button>
  );
}
