import { useEffect, useEffectEvent, type RefObject } from "react";

type OpenOverlay = { surface: HTMLElement; returnTo: Element | null };

const openOverlays: OpenOverlay[] = [];

export const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const isTabbable = (el: HTMLElement) =>
  el.tabIndex >= 0 &&
  el.getClientRects().length > 0 &&
  getComputedStyle(el).visibility === "visible";

const isTopOverlay = (surface: HTMLElement | null) =>
  surface !== null && openOverlays.at(-1)?.surface === surface;

function keepTabInside(surface: HTMLElement, e: KeyboardEvent) {
  const items = [...surface.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isTabbable);
  const current = document.activeElement;
  const edge = e.shiftKey ? items[0] : items.at(-1);
  const inside = surface.contains(current) && !(e.shiftKey && current === surface);
  if (edge && inside && current !== edge) return;
  e.preventDefault();
  (e.shiftKey ? items.at(-1) : items[0])?.focus();
}

function removeOverlay(overlay: OpenOverlay) {
  const index = openOverlays.indexOf(overlay);
  openOverlays.splice(index, 1);
  const above = openOverlays[index];
  if (above) {
    if (overlay.surface.contains(above.returnTo)) above.returnTo = overlay.returnTo;
    return;
  }
  if (overlay.returnTo instanceof HTMLElement) overlay.returnTo.focus();
  const below = openOverlays.at(-1)?.surface;
  if (below && !below.contains(document.activeElement)) below.focus();
}

export function useOverlay(
  surfaceRef: RefObject<HTMLElement | null>,
  onEscape: () => void,
  triggerRef?: RefObject<HTMLElement | null>,
) {
  const escape = useEffectEvent(onEscape);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const overlay = { surface, returnTo: triggerRef?.current ?? document.activeElement };
    openOverlays.push(overlay);
    const onKey = (e: KeyboardEvent) => {
      if (!isTopOverlay(surface)) return;
      if (e.key === "Tab") keepTabInside(surface, e);
      if (e.key !== "Escape") return;
      if (e.target instanceof Element && e.target.closest("[data-owns-escape]")) return;
      e.stopImmediatePropagation();
      escape();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      removeOverlay(overlay);
    };
  }, [surfaceRef, triggerRef]);
}

export function keepFocusInOverlay(press: Pick<MouseEvent, "target" | "preventDefault">) {
  if (openOverlays.length === 0) return;
  if (press.target instanceof Element && !press.target.closest("button")) press.preventDefault();
}

function consumePress(press: MouseEvent) {
  press.preventDefault();
  press.stopPropagation();
  const ended = new AbortController();
  const nextOnly = { capture: true, once: true, signal: ended.signal };
  const swallow = (click: MouseEvent) => {
    click.preventDefault();
    click.stopPropagation();
  };
  window.addEventListener("click", swallow, nextOnly);
  for (const end of ["mouseup", "contextmenu"])
    window.addEventListener(end, () => setTimeout(() => ended.abort()), nextOnly);
}

export function usePressOutside(
  surfaceRef: RefObject<HTMLElement | null>,
  onPressOutside: () => void,
  triggerRef: RefObject<HTMLElement | null>,
) {
  const pressOutside = useEffectEvent(onPressOutside);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const surface = surfaceRef.current;
      if (!(e.target instanceof Element) || !isTopOverlay(surface)) return;
      if (surface?.contains(e.target) || triggerRef.current?.contains(e.target)) return;
      if (e.target.closest("[data-snackbars]")) return;
      if (openOverlays.length > 1) consumePress(e);
      else if (!e.target.closest(FOCUSABLE)) e.preventDefault();
      pressOutside();
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [surfaceRef, triggerRef]);
}
