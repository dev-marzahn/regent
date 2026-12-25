"use client";

import Link from "next/link";
import {
  useId,
  useImperativeHandle,
  useRef,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import { guardActivation, guardKeyActivation } from "./activation";
import { cn } from "./cn";
import { Tooltip } from "./frame/Tooltip";
import { Icon } from "./Icon";

const BASE =
  "ui-button text-label-large ui-control ui-press-shape inline-flex flex-none items-center justify-center whitespace-nowrap border border-transparent bg-transparent";
export const HIT_AREA =
  "absolute top-1/2 left-1/2 min-h-[max(100%,var(--ui-target))] min-w-[max(100%,var(--ui-target))] -translate-x-1/2 -translate-y-1/2";
const CENTER_IDLE =
  "transition-transform duration-[var(--motion-effects-fast-duration)] ease-[var(--motion-effects-fast-easing)] motion-reduce:transition-none";
const SHIFT_IDLE =
  "ltr:translate-x-[calc((var(--icon-inline)+var(--ui-btn-gap))/2)] rtl:-translate-x-[calc((var(--icon-inline)+var(--ui-btn-gap))/2)]";

export const BUTTON_SIZES = {
  xs: {
    cls: "ui-button-xs px-3",
    chip: "size-6",
    pad: "pe-1",
    phonePad: "max-sm:ps-1",
    icon: 20,
    iconOnly: 20,
  },
  s: {
    cls: "ui-button-s px-4",
    chip: "size-7",
    pad: "pe-1.5",
    phonePad: "max-sm:ps-1.5",
    icon: 20,
    iconOnly: 24,
  },
  m: {
    cls: "ui-button-m px-6 text-title-medium",
    chip: "size-10",
    pad: "pe-2",
    phonePad: "max-sm:ps-2",
    icon: 24,
    iconOnly: 24,
  },
} as const;
export const ICON_WIDTHS = {
  xs: { uniform: "w-8", narrow: "w-7", wide: "w-10" },
  s: { uniform: "w-10", narrow: "w-8", wide: "w-13" },
  m: { uniform: "w-14", narrow: "w-12", wide: "w-18" },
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

interface ButtonLook {
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: "round" | "square";
  icon?: string;
  trailingIcon?: string;
  phoneIcon?: true | string;
  iconOnly?: boolean;
  children?: ReactNode;
}

export interface ButtonProps extends ButtonLook, ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  loading?: boolean;
  href?: undefined;
}

type LinkAttributes = AnchorHTMLAttributes<HTMLAnchorElement> & {
  ref?: Ref<HTMLAnchorElement>;
  href: string;
};
export type ButtonLinkProps = ButtonLook &
  LinkAttributes & { loading?: undefined; disabled?: undefined };

function PageOrFileLink({ children, ...props }: LinkAttributes) {
  const staysInApp = props.target === undefined && props.download === undefined;
  return staysInApp ? <Link {...props}>{children}</Link> : <a {...props}>{children}</a>;
}

export function ProgressArc({ spinning }: { spinning: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-[var(--icon-inline)] shrink-0 rounded-pill border-[length:var(--icon-stroke)] border-current border-e-transparent",
        spinning && "animate-spin motion-reduce:animate-none",
      )}
    />
  );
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
        <ProgressArc spinning={busy} />
      </span>
    </span>
  );
}

function SlotIcon({ name, phoneName, size }: { name?: string; phoneName?: string; size: number }) {
  if (!phoneName || phoneName === name) return name && <Icon name={name} size={size} />;
  return (
    <>
      <span className="flex sm:hidden">
        <Icon name={phoneName} size={size} />
      </span>
      {name && (
        <span className="hidden sm:flex">
          <Icon name={name} size={size} />
        </span>
      )}
    </>
  );
}

function resolveSlot({
  hasLabel,
  hasChip,
  name,
  phoneName,
  iconSize,
  chipClass,
  disabled,
  children,
}: {
  hasLabel: boolean;
  hasChip: boolean;
  name?: string;
  phoneName?: string;
  iconSize: number;
  chipClass: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  if (!hasLabel) {
    return {
      kind: "iconOnly" as const,
      className: undefined,
      content: (
        <>
          {children}
          {name && <Icon name={name} size={iconSize} />}
        </>
      ),
    };
  }
  if (hasChip) {
    return {
      kind: "chip" as const,
      className: cn("rounded-pill", chipClass, !disabled && "bg-accent-chip"),
      content: (
        <SlotIcon name={name ?? "arrow_forward"} phoneName={phoneName} size={iconSize - 4} />
      ),
    };
  }
  const content = <SlotIcon name={name} phoneName={phoneName} size={iconSize} />;
  if (name) return { kind: "icon" as const, className: undefined, content };
  return {
    kind: "empty" as const,
    className: phoneName ? "sm:size-[var(--icon-inline)]" : "size-[var(--icon-inline)]",
    content,
  };
}

function ButtonBase({
  iconPosition,
  variant = "secondary",
  size = "s",
  iconSize = BUTTON_SIZES[size].icon,
  shape = "round",
  icon,
  trailingIcon,
  phoneIcon,
  loading,
  iconOnly,
  disabled,
  className,
  children,
  ...rest
}: (ButtonProps | ButtonLinkProps) & { iconPosition: "start" | "end"; iconSize?: number }) {
  const labelId = useId();
  const spec = BUTTON_SIZES[size];
  const hasLabel = !iconOnly && !!children;
  const hasChip = hasLabel && variant === "primary";
  const name = icon ?? trailingIcon;
  const ownOrNamedPhoneIcon = phoneIcon === true ? name : phoneIcon;
  const phoneName = hasLabel ? ownOrNamedPhoneIcon : undefined;
  const busy = Boolean(loading);
  const slot = resolveSlot({
    hasLabel,
    hasChip,
    name,
    phoneName,
    iconSize,
    chipClass: spec.chip,
    disabled,
    children,
  });
  const square = shape === "square" && "ui-button-square";
  const chipPad = hasChip && cn(spec.pad, phoneName && spec.phonePad);
  const sCls = cn(BASE, VARIANTS[variant], spec.cls, square, chipPad);
  const centred = slot.kind === "empty" && cn(CENTER_IDLE, !busy && SHIFT_IDLE);
  const label =
    centred || phoneName ? (
      <span id={phoneName && labelId} className={cn(centred, phoneName && "max-sm:hidden")}>
        {children}
      </span>
    ) : (
      hasLabel && children
    );
  const iconSlot = (
    <BusySlot busy={busy} className={slot.className}>
      {slot.content}
    </BusySlot>
  );
  const lookAndName = {
    className: cn(sCls, className),
    "aria-labelledby": phoneName && labelId,
  };
  const content = (
    <>
      <span aria-hidden data-hit-area className={HIT_AREA} />
      {iconPosition === "start" && iconSlot}
      {label}
      {iconPosition === "end" && iconSlot}
    </>
  );
  if (rest.href !== undefined) {
    return (
      <PageOrFileLink {...lookAndName} {...rest}>
        {content}
      </PageOrFileLink>
    );
  }
  return (
    <button
      disabled={disabled}
      {...lookAndName}
      {...rest}
      type={rest.type ?? "button"}
      aria-busy={busy || undefined}
      aria-disabled={busy && !disabled ? true : rest["aria-disabled"]}
      onClick={guardActivation(rest.onClick)}
      onPointerDown={guardActivation(rest.onPointerDown)}
      onKeyDown={guardKeyActivation(rest.onKeyDown)}
    >
      {content}
      <span className="sr-only" aria-live="polite">
        {busy ? "Working" : ""}
      </span>
    </button>
  );
}

export function Button(props: ButtonProps | ButtonLinkProps) {
  return <ButtonBase {...props} iconPosition="end" />;
}

type IconBase = Omit<
  ButtonProps,
  "children" | "icon" | "phoneIcon" | "iconOnly" | "variant" | "title"
> & {
  icon: string;
  label: string;
  width?: "uniform" | "narrow" | "wide";
};
export type IconButtonProps =
  | (IconBase & { variant?: ToggleVariant; pressed?: boolean })
  | (IconBase & { variant: Exclude<ButtonVariant, ToggleVariant>; pressed?: never });

export function IconButton(props: IconButtonProps) {
  const { icon, label, variant = "ghost", size = "s", shape = "round", ...p } = props;
  const { width = "uniform", pressed, className, ref, ...rest } = p;
  const toggle = resolveToggle(variant, pressed, shape, rest["aria-pressed"]);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useImperativeHandle<HTMLButtonElement | null, HTMLButtonElement | null>(
    ref,
    () => buttonRef.current,
    [],
  );
  return (
    <>
      <Button
        {...rest}
        ref={buttonRef}
        variant={variant}
        size={size}
        shape={toggle.shape}
        iconOnly
        aria-label={label}
        aria-pressed={toggle.ariaPressed}
        className={cn("px-0", ICON_WIDTHS[size][width], toggle.cls, className)}
      >
        <Icon name={icon} size={BUTTON_SIZES[size].iconOnly} filled={toggle.on} />
      </Button>
      <Tooltip anchorRef={buttonRef} label={label} />
    </>
  );
}

type ActionProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> &
  Pick<ButtonProps, "ref" | "loading">;

export type AddButtonProps = ActionProps & Pick<ButtonProps, "size">;

export function AddButton({ className, children, ...rest }: AddButtonProps) {
  return (
    <ButtonBase
      {...rest}
      icon="add"
      iconPosition="start"
      className={cn(
        "ui-button-add w-full justify-start border-dashed text-start whitespace-normal",
        className,
      )}
    >
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </ButtonBase>
  );
}

export type BackButtonProps = Omit<ActionProps, "children"> & {
  destination: string;
  iconOnly?: boolean;
};

export function BackButton({ destination, iconOnly, ...rest }: BackButtonProps) {
  const label = `Back to ${destination}`;
  if (iconOnly) return <IconButton {...rest} icon="arrow_back" label={label} />;
  return (
    <ButtonBase
      {...rest}
      variant="ghost"
      icon="arrow_back"
      iconSize={16}
      iconPosition="start"
      aria-label={label}
    >
      {destination}
    </ButtonBase>
  );
}
