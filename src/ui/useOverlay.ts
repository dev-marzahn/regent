import { useEffect, useEffectEvent, type RefObject } from "react";
import { flushSync } from "react-dom";

type TabBehaviour = "stays inside" | "closes and moves on" | "leaves it open";

type OpenOverlay = {
  surface: HTMLElement;
  returnTo: () => Element | null;
  tab: () => TabBehaviour;
  close: () => void;
};

const openOverlays: OpenOverlay[] = [];

export const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export const TEXT_ENTRY =
  "input:not([type=hidden],[type=checkbox],[type=radio],[type=button],[type=submit],[type=reset],[type=range],[type=color],[type=file],[disabled],[readonly]),textarea:not([disabled],[readonly]),[contenteditable]:not([contenteditable=false])";

const isTabbable = (el: HTMLElement) =>
  el.tabIndex >= 0 &&
  !el.matches(":disabled, [inert] *, [inert]") &&
  el.getClientRects().length > 0 &&
  getComputedStyle(el).visibility === "visible";

export const isTopOverlay = (surface: HTMLElement | null) =>
  surface !== null && openOverlays.at(-1)?.surface === surface;

const WHAT_BROWSERS_SKIP_BY = ["type", "href", "tabindex"];

function hiddenStop(name: string) {
  const stop = document.createElement(name);
  stop.className = "fixed top-0 opacity-0";
  return stop;
}

function standInFor(control: HTMLElement) {
  const standIn = hiddenStop(control.localName);
  for (const name of WHAT_BROWSERS_SKIP_BY) {
    const value = control.getAttribute(name);
    if (value !== null) standIn.setAttribute(name, value);
  }
  standIn.addEventListener("focus", () => control.focus());
  return standIn;
}

function placeStandIns(
  surface: HTMLElement,
  items: HTMLElement[],
  current: HTMLElement,
  shiftKey: boolean,
) {
  const start = hiddenStop("div");
  start.tabIndex = -1;
  const end = hiddenStop("div");
  end.tabIndex = 0;
  end.addEventListener("focus", () => current.focus());
  const standIns = items.map(standInFor);
  if (shiftKey) surface.before(end, ...standIns, start);
  else surface.after(start, ...standIns, end);
  return { start, stops: [start, ...standIns, end] };
}

function removeOnceTabIsOver(stops: HTMLElement[], current: HTMLElement) {
  const over = new AbortController();
  const remove = () => {
    over.abort();
    if (stops.some((stop) => stop === document.activeElement)) current.focus();
    for (const stop of stops) stop.remove();
  };
  for (const sign of ["focusin", "keyup", "keydown"])
    window.addEventListener(sign, remove, { capture: true, signal: over.signal });
}

function keepTabInside(surface: HTMLElement, { shiftKey }: KeyboardEvent) {
  const items = [...surface.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isTabbable);
  const focused = document.activeElement;
  const inside = surface.contains(focused);
  const current = inside && focused instanceof HTMLElement ? focused : surface;
  const edge = shiftKey ? items[0] : items.at(-1);
  const leaves = !edge || !inside || current === edge || (shiftKey && current === surface);
  const { start, stops } = placeStandIns(surface, items, current, shiftKey);
  if (leaves) start.focus();
  removeOnceTabIsOver(stops, current);
}

function handleTab(overlay: OpenOverlay, e: KeyboardEvent) {
  const tab = overlay.tab();
  if (tab === "stays inside") keepTabInside(overlay.surface, e);
  if (tab !== "closes and moves on") return;
  const below = openOverlays[openOverlays.indexOf(overlay) - 1];
  flushSync(overlay.close);
  if (below) handleTab(below, e);
}

const isModeless = (overlay: OpenOverlay) => overlay.tab() === "leaves it open";

const hasFocus = ({ surface }: OpenOverlay) => surface.contains(document.activeElement);

const leavesFocusOnPage = (overlay: OpenOverlay) =>
  isModeless(overlay) && document.activeElement !== document.body && !hasFocus(overlay);

function removeOverlay(overlay: OpenOverlay) {
  const index = openOverlays.indexOf(overlay);
  openOverlays.splice(index, 1);
  const above = openOverlays[index];
  if (above) {
    if (overlay.surface.contains(above.returnTo())) above.returnTo = overlay.returnTo;
    return;
  }
  const returnTo = overlay.returnTo();
  if (returnTo instanceof HTMLElement && !leavesFocusOnPage(overlay)) returnTo.focus();
  const below = openOverlays.at(-1);
  if (below && !hasFocus(below) && !leavesFocusOnPage(below)) below.surface.focus();
}

export function useOverlay(
  surfaceRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  triggerRef?: RefObject<HTMLElement | null>,
  tab: TabBehaviour = "stays inside",
  findReturnTarget?: () => HTMLElement | null,
) {
  const close = useEffectEvent(onClose);
  const currentTab = useEffectEvent(() => tab);
  const returnTarget = useEffectEvent(() => findReturnTarget?.());
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const opener = triggerRef?.current ?? document.activeElement;
    const overlay: OpenOverlay = {
      surface,
      returnTo: () => returnTarget() ?? opener,
      tab: () => currentTab(),
      close: () => close(),
    };
    openOverlays.push(overlay);
    const onKey = (e: KeyboardEvent) => {
      if (!isTopOverlay(surface)) return;
      if (e.key === "Tab") handleTab(overlay, e);
      if (e.key !== "Escape") return;
      if (e.target instanceof Element && e.target.closest("[data-owns-escape]")) return;
      e.stopImmediatePropagation();
      close();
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

const isOnLabelOf = (trigger: HTMLElement | null, target: Element) =>
  trigger instanceof HTMLButtonElement &&
  [...trigger.labels].some((label) => label.contains(target));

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
      const trigger = triggerRef.current;
      if (surface?.contains(e.target) || trigger?.contains(e.target)) return;
      if (isOnLabelOf(trigger, e.target)) return e.preventDefault();
      if (e.target.closest("[data-snackbars]")) return;
      if (openOverlays.slice(0, -1).some((below) => !isModeless(below))) consumePress(e);
      else if (!e.target.closest(FOCUSABLE)) e.preventDefault();
      pressOutside();
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [surfaceRef, triggerRef]);
}
