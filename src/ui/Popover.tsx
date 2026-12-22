"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { guardActivation } from "./activation";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { useAnchoredPlacement, type Placement } from "./useAnchoredPlacement";
import { useClosingMotion } from "./useClosingMotion";
import { useOverlay, usePressOutside } from "./useOverlay";

type PopoverSurfaceProps = {
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  side?: Extract<Placement, "right" | "bottom-end" | "bottom-start">;
  className?: string;
  children: ReactNode;
};

export function Popover({ open, ...surface }: PopoverSurfaceProps & { open: boolean }) {
  const { anchorRef } = surface;
  useLayoutEffect(() => {
    anchorRef.current?.setAttribute("aria-haspopup", "menu");
    anchorRef.current?.setAttribute("aria-expanded", String(open));
  }, [anchorRef, open]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(<PopoverSurface {...surface} />, document.body);
}

const itemsOf = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLElement>("[role^='menuitem']"),
];

function nextIndex(key: string, index: number, length: number) {
  if (key === "ArrowDown") return (index + 1) % length;
  if (key === "ArrowUp") return index <= 0 ? length - 1 : index - 1;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return null;
}

function moveFocus(e: KeyboardEvent<HTMLElement>) {
  e.stopPropagation();
  const items = itemsOf(e.currentTarget);
  const current = items.findIndex((item) => item === document.activeElement);
  const next = nextIndex(e.key, current, items.length);
  if (next === null) return;
  e.preventDefault();
  items[next]?.focus();
}

function PopoverSurface({
  onClose,
  anchorRef,
  side = "bottom-end",
  className,
  children,
}: PopoverSurfaceProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerId = useId();
  useAnchoredPlacement(panelRef, anchorRef, side);
  useClosingMotion(panelRef, anchorRef);
  useOverlay(panelRef, onClose, anchorRef);
  usePressOutside(panelRef, onClose, anchorRef);

  useEffect(() => {
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    if (!panel || !anchor) return;
    anchor.id ||= triggerId;
    panel.setAttribute("aria-labelledby", anchor.id);
    (itemsOf(panel)[0] ?? panel).focus({ preventScroll: true });
  }, [anchorRef, triggerId]);

  return (
    <div
      ref={panelRef}
      role="menu"
      tabIndex={-1}
      data-overlay-part
      onKeyDown={moveFocus}
      className={cn(
        "ui-popover fixed z-[100] max-h-[calc(100dvh-var(--space-16))] w-max max-w-[calc(100vw-var(--space-16))] min-w-[calc(var(--space-32)*6)] overflow-y-auto rounded-brand-lg border border-border bg-surface p-(--space-4) text-text shadow-elev outline-none",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  children,
  detail,
  onClick,
  href,
  external,
  danger,
  trailing,
  checked,
  disabled,
}: {
  icon?: string;
  children: ReactNode;
  detail?: ReactNode;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
}) {
  const row = {
    role: checked === undefined ? "menuitem" : "menuitemcheckbox",
    "aria-checked": checked,
    "aria-disabled": disabled || undefined,
    onClick: guardActivation(onClick),
    className: cn(
      "ui-control flex min-h-(--ui-target) w-full items-center gap-(--space-12) rounded-medium px-(--space-12) py-(--space-4) text-start text-label-large focus-visible:z-1",
      danger && "text-danger-text",
      checked && "bg-accent-soft text-accent-text",
    ),
  };
  const body = (
    <>
      {icon && <Icon name={icon} size={24} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
        {detail && <span className="block text-body-small text-text-muted">{detail}</span>}
      </span>
      {trailing}
      {external && <Icon name="arrow_outward" size={16} />}
      {checked !== undefined && (
        <Icon
          name="check"
          size={20}
          className={cn(
            "transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast motion-reduce:transition-none",
            !checked && "opacity-0",
          )}
        />
      )}
    </>
  );
  if (href) {
    return (
      <Link href={href} {...row} {...(external && { target: "_blank", rel: "noreferrer" })}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" {...row}>
      {body}
    </button>
  );
}

export function MenuSeparator() {
  return <hr className="my-(--space-4) border-border-subtle" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-(--space-12) pt-(--space-8) pb-(--space-4) text-label-medium text-text-muted">
      {children}
    </div>
  );
}
