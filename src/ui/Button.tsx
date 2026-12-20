"use client";

import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { guardActivation, guardKeyActivation } from "./activation";
import { cn } from "./cn";
import { Icon } from "./Icon";

const BASE =
  "ui-control ui-press-shape inline-flex flex-none items-center justify-center whitespace-nowrap border border-transparent bg-transparent font-medium [--button-xs:var(--target-dense)] [--button-s:calc(var(--target-dense)+var(--space-8))] [--button-m:calc(var(--target-dense)+var(--space-24))] [--ui-layer-inset:calc(var(--hairline)*-1)] [--ui-target:var(--target-touch)] lg:[--ui-target:var(--target-dense)]";
const LABEL =
  "text-[length:var(--type-label-large-touch-size)] leading-[var(--type-label-large-touch-line-height)] lg:text-[length:var(--type-label-large-dense-size)] lg:leading-[var(--type-label-large-dense-line-height)]";
const TITLE =
  "text-[length:var(--type-title-medium-touch-size)] leading-[var(--type-title-medium-touch-line-height)] lg:text-[length:var(--type-title-medium-dense-size)] lg:leading-[var(--type-title-medium-dense-line-height)]";
const HIT =
  "absolute top-1/2 left-1/2 min-h-[max(100%,var(--ui-target))] min-w-[max(100%,var(--ui-target))] -translate-x-1/2 -translate-y-1/2";
const ARC =
  "size-[var(--icon-inline)] rounded-pill border-[length:var(--icon-stroke)] border-current border-e-transparent";

const ROUND = "[--ui-rest-radius:calc(var(--ui-btn-h)/2)] [--ui-press-radius:var(--radius-medium)]";
const ROUND_LG =
  "[--ui-rest-radius:calc(var(--ui-btn-h)/2)] [--ui-press-radius:var(--radius-brand-lg)]";
const SQ_LG = "[--ui-rest-radius:var(--radius-brand-lg)] [--ui-press-radius:var(--radius-medium)]";
const SM_H =
  "h-[var(--button-xs)] [--ui-btn-h:var(--button-xs)] [--ui-btn-gap:var(--space-4)] px-3 gap-[var(--ui-btn-gap)]";
const MD_H =
  "h-[var(--button-s)] [--ui-btn-h:var(--button-s)] [--ui-btn-gap:var(--space-8)] px-4 gap-[var(--ui-btn-gap)]";
const LG_H =
  "h-[var(--button-m)] [--ui-btn-h:var(--button-m)] [--ui-btn-gap:var(--space-8)] px-6 gap-[var(--ui-btn-gap)]";
const CENTER_IDLE =
  "transition-transform duration-[var(--motion-effects-fast-duration)] ease-[var(--motion-effects-fast-easing)] motion-reduce:transition-none";
const SHIFT_IDLE =
  "ltr:translate-x-[calc((var(--icon-inline)+var(--ui-btn-gap))/2)] rtl:-translate-x-[calc((var(--icon-inline)+var(--ui-btn-gap))/2)]";

export const BUTTON_SIZES = {
  sm: { cls: `${SM_H} ${LABEL}`, chip: "size-6", pad: "pe-1", icon: 20, iconOnly: 20 },
  md: { cls: `${MD_H} ${LABEL}`, chip: "size-7", pad: "pe-1.5", icon: 20, iconOnly: 24 },
  lg: { cls: `${LG_H} ${TITLE}`, chip: "size-10", pad: "pe-2", icon: 24, iconOnly: 24 },
} as const;
export const ICON_WIDTHS = {
  sm: { uniform: "w-8", narrow: "w-7", wide: "w-10" },
  md: { uniform: "w-10", narrow: "w-8", wide: "w-13" },
  lg: { uniform: "w-14", narrow: "w-12", wide: "w-18" },
} as const;
const RADII = {
  sm: { round: ROUND, square: "" },
  md: { round: ROUND, square: "" },
  lg: { round: ROUND_LG, square: SQ_LG },
} as const;
const VARIANTS = {
  primary: "bg-accent text-accent-fg ui-disabled-contained",
  tonal: "bg-accent-container text-on-accent-container ui-disabled-contained",
  secondary: "border-border-strong text-text ui-disabled-outlined",
  ghost: "text-text ui-disabled-text",
  inverse: "bg-inverse text-inverse-fg ui-disabled-contained",
  danger: "bg-danger text-on-danger ui-disabled-contained",
  dangerTonal: "bg-danger-container text-on-danger-container ui-disabled-contained",
} as const;
const SEC_ON = "border-transparent bg-inverse text-inverse-fg";
const ICON_TOGGLE = {
  ghost: { off: "", on: "text-accent-text", onShape: "round" },
  primary: { off: "bg-surface-2 text-text", on: "", onShape: "square" },
  tonal: { off: "bg-surface-2 text-text", on: "", onShape: "square" },
  secondary: { off: "", on: SEC_ON, onShape: "square" },
} as const;

export type ButtonVariant = keyof typeof VARIANTS;
export type ButtonSize = keyof typeof BUTTON_SIZES;
type ToggleVariant = keyof typeof ICON_TOGGLE;
const isToggle = (v: ButtonVariant): v is ToggleVariant => v in ICON_TOGGLE;

function resolveToggle(
  variant: ButtonVariant,
  pressed: boolean | undefined,
  shape: "round" | "square",
  fallbackPressed: ButtonProps["aria-pressed"],
) {
  if (pressed === undefined || !isToggle(variant)) {
    return { cls: "", shape, on: false, ariaPressed: fallbackPressed };
  }
  const spec = ICON_TOGGLE[variant];
  return {
    cls: pressed ? spec.on : spec.off,
    shape: pressed && spec.onShape === "square" ? ("square" as const) : shape,
    on: pressed,
    ariaPressed: pressed,
  };
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: "round" | "square";
  icon?: string;
  trailingIcon?: string;
  loading?: boolean;
  iconOnly?: boolean;
  children?: ReactNode;
}

function BusySlot({
  busy,
  className,
  children,
}: {
  busy: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <span className={cn("relative inline-grid place-items-center", className)}>
      <span className="ui-busy-content inline-flex items-center justify-center gap-[inherit]">
        {children}
      </span>
      <span aria-hidden className="ui-busy-indicator">
        <span className={cn(ARC, busy && "animate-spin motion-reduce:animate-none")} />
      </span>
    </span>
  );
}

function resolveSlot(
  hasLabel: boolean,
  hasChip: boolean,
  name: string | undefined,
  spec: (typeof BUTTON_SIZES)[ButtonSize],
  disabled: boolean | undefined,
  children: ReactNode,
) {
  if (!hasLabel) {
    return {
      kind: "iconOnly" as const,
      className: undefined,
      content: (
        <>
          {children}
          {name && <Icon name={name} size={spec.icon} />}
        </>
      ),
    };
  }
  if (hasChip) {
    return {
      kind: "chip" as const,
      className: cn("rounded-pill", spec.chip, !disabled && "bg-accent-chip"),
      content: <Icon name={name ?? "arrow_forward"} size={spec.icon - 4} />,
    };
  }
  if (name) {
    return {
      kind: "icon" as const,
      className: undefined,
      content: <Icon name={name} size={spec.icon} />,
    };
  }
  return {
    kind: "empty" as const,
    className: "size-[var(--icon-inline)]",
    content: null,
  };
}

export function Button(props: ButtonProps) {
  const { variant = "secondary", size = "sm", shape = "round", icon, trailingIcon, ...p } = props;
  const { loading, iconOnly, disabled, className, children, type = "button", ...rest } = p;
  const spec = BUTTON_SIZES[size];
  const hasLabel = !iconOnly && !!children;
  const hasChip = hasLabel && variant === "primary";
  const busy = Boolean(loading);
  const slot = resolveSlot(hasLabel, hasChip, icon ?? trailingIcon, spec, disabled, children);
  const sCls = cn(BASE, VARIANTS[variant], spec.cls, RADII[size][shape], hasChip && spec.pad);
  const label =
    slot.kind === "empty" ? (
      <span className={cn(CENTER_IDLE, !busy && SHIFT_IDLE)}>{children}</span>
    ) : (
      hasLabel && children
    );
  return (
    <button
      type={type}
      disabled={disabled}
      className={cn(sCls, className)}
      {...rest}
      aria-busy={busy || undefined}
      aria-disabled={busy && !disabled ? true : rest["aria-disabled"]}
      onClick={guardActivation(rest.onClick)}
      onPointerDown={guardActivation(rest.onPointerDown)}
      onKeyDown={guardKeyActivation(rest.onKeyDown)}
    >
      <span aria-hidden className={HIT} />
      {label}
      <BusySlot busy={busy} className={slot.className}>
        {slot.content}
      </BusySlot>
      <span className="sr-only" aria-live="polite">
        {busy ? "Working" : ""}
      </span>
    </button>
  );
}

type IconBase = Omit<ButtonProps, "children" | "icon" | "iconOnly" | "variant"> & {
  icon: string;
  label: string;
  width?: "uniform" | "narrow" | "wide";
};
export type IconButtonProps =
  | (IconBase & { variant?: ToggleVariant; pressed?: boolean })
  | (IconBase & { variant: Exclude<ButtonVariant, ToggleVariant>; pressed?: never });

export function IconButton(props: IconButtonProps) {
  const { icon, label, variant = "ghost", size = "sm", shape = "round", ...p } = props;
  const { width = "uniform", pressed, className, ...rest } = p;
  const toggle = resolveToggle(variant, pressed, shape, rest["aria-pressed"]);
  return (
    <Button
      {...rest}
      variant={variant}
      size={size}
      shape={toggle.shape}
      iconOnly
      aria-label={label}
      title={label}
      aria-pressed={toggle.ariaPressed}
      className={cn("px-0", ICON_WIDTHS[size][width], toggle.cls, className)}
    >
      <Icon name={icon} size={BUTTON_SIZES[size].iconOnly} filled={toggle.on} />
    </Button>
  );
}
