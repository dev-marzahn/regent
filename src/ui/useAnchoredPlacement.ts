import { useLayoutEffect, type RefObject } from "react";
import { isRightToLeft } from "./direction";

const SPACE_4 = 4;
const SPACE_8 = 8;

type Size = { width: number; height: number };
type Point = { start: number; top: number };
type Anchor = Size & Point & { end: number; bottom: number };
type Place = (anchor: Anchor, surface: Size, viewport: Size) => Point;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const insideViewport = (start: number, size: number, viewport: number) =>
  clamp(start, SPACE_8, Math.max(SPACE_8, viewport - SPACE_8 - size));
const fits = (start: number, size: number, viewport: number) =>
  insideViewport(start, size, viewport) === start;

function readAnchor(element: HTMLElement, viewportWidth: number, mirrored: boolean): Anchor {
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  const [start, end] = mirrored ? [viewportWidth - right, viewportWidth - left] : [left, right];
  return { start, end, top, bottom, width, height };
}

function belowOrAbove(anchor: Anchor, height: number, viewport: number) {
  const below = anchor.bottom + SPACE_4;
  const above = anchor.top - SPACE_4 - height;
  const moreRoomAbove = anchor.top > viewport - anchor.bottom;
  return !fits(below, height, viewport) && moreRoomAbove ? above : below;
}

const roomBeside = (anchor: Anchor, top: number, viewport: number) =>
  (top < anchor.top ? anchor.top - SPACE_4 : viewport - top) - SPACE_8;

const PLACEMENTS = {
  "bottom-start": (anchor, { width, height }, viewport) => ({
    start: fits(anchor.start, width, viewport.width) ? anchor.start : anchor.end - width,
    top: belowOrAbove(anchor, height, viewport.height),
  }),
  "bottom-end": (anchor, { width, height }, viewport) => ({
    start: fits(anchor.end - width, width, viewport.width) ? anchor.end - width : anchor.start,
    top: belowOrAbove(anchor, height, viewport.height),
  }),
  "bottom-center": (anchor, { width, height }, viewport) => ({
    start: anchor.start + (anchor.width - width) / 2,
    top: belowOrAbove(anchor, height, viewport.height),
  }),
  end: (anchor) => ({ start: anchor.end + SPACE_8, top: anchor.top }),
  "end-center": (anchor, { height }) => ({
    start: anchor.end + SPACE_8,
    top: anchor.top + (anchor.height - height) / 2,
  }),
} satisfies Record<string, Place>;

export type Placement = keyof typeof PLACEMENTS;

function placeBeside(anchorElement: HTMLElement, surface: HTMLElement, placement: Placement) {
  const viewport = { width: document.documentElement.clientWidth, height: window.innerHeight };
  const mirrored = isRightToLeft(surface);
  const anchor = readAnchor(anchorElement, viewport.width, mirrored);
  surface.style.setProperty("--anchor-width", `${anchor.width}px`);
  const size = { width: surface.offsetWidth, height: surface.offsetHeight };
  const wanted = PLACEMENTS[placement](anchor, size, viewport);
  surface.style.setProperty(
    "--anchor-room",
    `${roomBeside(anchor, wanted.top, viewport.height)}px`,
  );
  size.height = surface.offsetHeight;
  const start = insideViewport(wanted.start, size.width, viewport.width);
  const top = insideViewport(wanted.top, size.height, viewport.height);
  const nearestStart = clamp(anchor.start + anchor.width / 2 - start, 0, size.width);
  const nearestX = mirrored ? size.width - nearestStart : nearestStart;
  const nearestY = clamp(anchor.top + anchor.height / 2 - top, 0, size.height);
  surface.style.insetInlineStart = `${start}px`;
  surface.style.top = `${top}px`;
  surface.style.transformOrigin = `${nearestX}px ${nearestY}px`;
}

export function useAnchoredPlacement(
  surfaceRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<HTMLElement | null>,
  placement: Placement,
) {
  useLayoutEffect(() => {
    const place = () => {
      if (anchorRef.current && surfaceRef.current)
        placeBeside(anchorRef.current, surfaceRef.current, placement);
    };
    place();
    const resizes = new ResizeObserver(place);
    for (const { current } of [anchorRef, surfaceRef]) if (current) resizes.observe(current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resizes.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [surfaceRef, anchorRef, placement]);
}
