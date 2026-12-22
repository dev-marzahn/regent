"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useAnchoredPlacement, type Placement } from "../useAnchoredPlacement";
import { useClosingMotion } from "../useClosingMotion";

const OPEN_POPOVER_TRIGGER = '[aria-haspopup][aria-expanded="true"]';

const ownPopoverIsOpen = (anchor: HTMLElement) =>
  anchor.matches(OPEN_POPOVER_TRIGGER) || anchor.querySelector(OPEN_POPOVER_TRIGGER) !== null;

const isKeyboardFocus = ({ target }: FocusEvent) =>
  target instanceof Element &&
  target.matches(":focus-visible") &&
  window.matchMedia("(hover: hover)").matches;

type TooltipProps = {
  anchorRef: RefObject<HTMLElement | null>;
  label: ReactNode;
  placement?: Extract<Placement, "bottom-center" | "right-center">;
};

export function Tooltip(props: TooltipProps) {
  const { anchorRef } = props;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const show = () => setShown(!ownPopoverIsOpen(anchor));
    const hide = () => setShown(false);
    const listening = new AbortController();
    const { signal } = listening;
    anchor.addEventListener("pointerenter", (e) => e.pointerType !== "touch" && show(), { signal });
    anchor.addEventListener("focusin", (e) => isKeyboardFocus(e) && show(), { signal });
    for (const end of ["pointerleave", "focusout", "click"])
      anchor.addEventListener(end, hide, { signal });
    return () => listening.abort();
  }, [anchorRef]);
  if (!shown) return null;
  return createPortal(
    <TooltipSurface {...props} onEscape={() => setShown(false)} />,
    document.body,
  );
}

function TooltipSurface({
  anchorRef,
  label,
  placement = "bottom-center",
  onEscape,
}: TooltipProps & { onEscape: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const escape = useEffectEvent(onEscape);
  useAnchoredPlacement(ref, anchorRef, placement);
  useClosingMotion(ref, anchorRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && escape();
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden
      data-overlay-part
      className="ui-tooltip pointer-events-none text-body-small fixed z-[120] w-max max-w-[calc(100vw-var(--space-16))] rounded-tag border border-inverse-fg bg-inverse px-(--space-8) py-(--space-4) wrap-anywhere text-inverse-fg"
    >
      {label}
    </div>
  );
}

export function RailTooltip({ label, children }: { label: ReactNode; children: ReactElement }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref}>
      {children}
      <Tooltip anchorRef={ref} label={label} placement="right-center" />
    </div>
  );
}
