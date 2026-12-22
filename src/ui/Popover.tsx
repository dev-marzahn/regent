"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { useClosingMotion } from "./useClosingMotion";
import { useOverlay, usePressOutside } from "./useOverlay";

type Side = "right" | "bottom-end" | "bottom-start";

function place(anchor: DOMRect, side: Side): React.CSSProperties {
  if (side === "right") return { left: anchor.right + 8, top: anchor.top };
  if (side === "bottom-start") return { left: anchor.left, top: anchor.bottom + 6 };
  return { right: window.innerWidth - anchor.right, top: anchor.bottom + 6 };
}

/**
 * Floating panel anchored to a trigger, rendered in a portal so it escapes
 * overflow clipping (e.g. the scrolling icon rail). Closes on outside click / Esc.
 */
export function Popover({ open, ...surface }: PopoverSurfaceProps & { open: boolean }) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(<PopoverSurface {...surface} />, document.body);
}

type PopoverSurfaceProps = {
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  side?: Side;
  className?: string;
  children: ReactNode;
};

function PopoverSurface({
  onClose,
  anchorRef,
  side = "right",
  className,
  children,
}: PopoverSurfaceProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({});
  useClosingMotion(panelRef, anchorRef);
  useOverlay(panelRef, onClose, anchorRef);
  usePressOutside(panelRef, onClose, anchorRef);

  useLayoutEffect(() => {
    if (!anchorRef.current) return;
    let s = place(anchorRef.current.getBoundingClientRect(), side);
    // keep inside the viewport vertically
    const h = panelRef.current?.offsetHeight ?? 0;
    if (typeof s.top === "number" && s.top + h > window.innerHeight - 8)
      s.top = Math.max(8, window.innerHeight - h - 8);
    // ...and horizontally: on narrow screens a wide menu would spill off the left/right edge
    const w = Math.min(panelRef.current?.offsetWidth ?? 0, window.innerWidth - 16);
    if (typeof s.right === "number" && window.innerWidth - s.right - w < 8)
      s = { left: 8, top: s.top };
    if (typeof s.left === "number" && s.left + w > window.innerWidth - 8)
      s = { left: Math.max(8, window.innerWidth - w - 8), top: s.top };
    setStyle({ ...s, maxWidth: "calc(100vw - 16px)" });
  }, [side, anchorRef]);

  return (
    <div
      ref={panelRef}
      data-overlay-part
      style={style}
      className={cn(
        "fixed z-[100] min-w-52 overflow-hidden rounded-xl border border-border bg-surface py-1 text-[13px] shadow-elev fade-in",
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
  onClick,
  href,
  external,
  danger,
  trailing,
  active,
}: {
  icon?: string;
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
  active?: boolean;
}) {
  const cls = cn(
    "flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors max-md:min-h-10",
    danger ? "text-danger-text hover:bg-danger-soft" : "text-text hover:bg-surface-2",
    active && "bg-accent-soft text-accent-text",
  );
  const body = (
    <>
      {icon && <Icon name={icon} size={18} className={danger || active ? "" : "text-text-muted"} />}
      <span className="flex-1 truncate">{children}</span>
      {trailing}
      {external && <Icon name="arrow_outward" size={14} className="text-text-subtle" />}
    </>
  );
  if (href) {
    return (
      <a
        href={href}
        onClick={onClick}
        className={cls}
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      >
        {body}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  );
}

export function MenuSeparator() {
  return <div className="my-1 h-px bg-border-subtle" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-text-subtle">
      {children}
    </div>
  );
}
