"use client";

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

const sizes = {
  xs: "h-7 max-md:h-10 gap-1 rounded-md px-2.5 text-[11px]",
  sm: "h-8 max-md:h-10 gap-1.5 rounded-lg px-3 text-xs",
  md: "h-9 max-md:h-10 gap-2 rounded-lg px-4 text-[13px]",
  lg: "h-10 gap-2 rounded-lg px-5 text-[13px]",
};

const iconSize = { xs: 14, sm: 16, md: 18, lg: 18 };

export default function Button({
  children,
  variant = "primary",
  size = "md",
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
    <Icon name={name} size={iconSize[size]} className={spin ? "animate-spin" : undefined} />
  );
  const trailingName = loading ? "progress_activity" : icon || iconRight;
  const trailing = trailingName ? glyph(trailingName, loading) : null;
  // Primary is a pill ending in an icon chip (see docs/DESIGN.md).
  const pill = (variant === "primary" || !variants[variant]) && !!children;
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition-colors",
        "focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50",
        variants[variant] || variants.primary,
        sizes[size] || sizes.md,
        pill && "rounded-full !pe-1.5",
        fullWidth && "w-full",
        className,
      )}
      disabled={disabled || loading}
      {...props}
    >
      {/* Icons always sit after the label; primary carries one in a chip (arrow by default). */}
      {!children && trailing}
      {children}
      {children && pill && (
        <span aria-hidden className="inline-flex size-6 items-center justify-center rounded-full bg-accent-fg/20">
          {trailing ?? glyph("arrow_forward")}
        </span>
      )}
      {children && !pill && trailing}
    </button>
  );
}
