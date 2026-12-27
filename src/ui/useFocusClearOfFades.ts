import { useEffect, type RefObject } from "react";

const PRIMARY_BUTTON = 0;
const PRESS_ENDS = ["mouseup", "contextmenu", "pointercancel", "blur"];

const controlAround = (element: HTMLElement) =>
  element.closest<HTMLElement>(".ui-field-box, .ui-segmented") ??
  element.closest<HTMLElement>(".ui-control") ??
  element;

function heightClearOfFades(view: HTMLElement) {
  const { scrollPaddingBlockStart, scrollPaddingBlockEnd } = getComputedStyle(view);
  return (
    view.clientHeight -
    Number.parseFloat(scrollPaddingBlockStart) -
    Number.parseFloat(scrollPaddingBlockEnd)
  );
}

function mirrorOf(field: HTMLTextAreaElement) {
  const mirror = document.createElement("div");
  const look = getComputedStyle(field);
  for (const property of Array.from(look))
    mirror.style.setProperty(property, look.getPropertyValue(property));
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    boxSizing: "border-box",
    width: `${field.clientWidth}px`,
    height: "auto",
    borderWidth: "0",
    transition: "none",
  });
  return mirror;
}

function cursorLine(field: HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd, selectionDirection } = field;
  const cursor = selectionDirection === "backward" ? selectionStart : selectionEnd;
  const mirror = mirrorOf(field);
  const afterCursor = document.createElement("span");
  afterCursor.textContent = value.slice(cursor) || ".";
  mirror.append(value.slice(0, cursor), afterCursor);
  document.body.append(mirror);
  const height = Number.parseFloat(mirror.style.lineHeight);
  const lowestTop = field.clientHeight - height;
  const top = Math.max(0, Math.min(afterCursor.offsetTop - field.scrollTop, lowestTop));
  mirror.remove();
  return { top, bottom: top + height };
}

function scrollToCursorLine(field: HTMLTextAreaElement) {
  const { top, bottom } = cursorLine(field);
  field.style.scrollMarginBlock = `${-top}px ${bottom - field.offsetHeight}px`;
  field.scrollIntoView({ block: "nearest" });
  field.style.scrollMarginBlock = "";
}

function scrollClearOfFades(view: HTMLElement, focused: HTMLElement) {
  const control = controlAround(focused);
  const fits = control.offsetHeight <= heightClearOfFades(view);
  if (!fits && focused instanceof HTMLTextAreaElement) scrollToCursorLine(focused);
  else control.scrollIntoView({ block: fits ? "nearest" : "start" });
}

export function useFocusClearOfFades(
  viewRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const view = viewRef.current;
    const content = contentRef.current;
    if (!view || !content) return;
    const mounted = new AbortController();
    const { signal } = mounted;
    let pressed: Element | null = null;

    const focusedInside = () => {
      const focused = document.activeElement;
      return focused instanceof HTMLElement && content.contains(focused) ? focused : null;
    };
    const followFocus = () => {
      const focused = focusedInside();
      if (focused && !controlAround(focused).contains(pressed)) scrollClearOfFades(view, focused);
    };
    const followCursor = () => {
      if (focusedInside() instanceof HTMLTextAreaElement) followFocus();
    };
    const followRelease = (released: Element) => {
      const focused = focusedInside();
      if (focused && controlAround(focused).contains(released)) scrollClearOfFades(view, focused);
    };
    const followPress = ({ button, target }: MouseEvent) => {
      if (button !== PRIMARY_BUTTON || !(target instanceof Element)) return;
      const press = new AbortController();
      const endPress = () => {
        press.abort();
        pressed = null;
        followRelease(target);
      };
      pressed = target;
      for (const end of PRESS_ENDS)
        window.addEventListener(end, endPress, { signal: press.signal });
    };

    content.addEventListener("focusin", followFocus, { signal });
    content.addEventListener("mousedown", followPress, { signal });
    document.addEventListener("selectionchange", followCursor, { signal });
    return () => mounted.abort();
  }, [viewRef, contentRef]);
}
