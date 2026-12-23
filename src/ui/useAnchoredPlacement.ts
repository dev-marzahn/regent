import { useLayoutEffect, type RefObject } from "react";

const SPACE_4 = 4;
const SPACE_8 = 8;

type Size = { width: number; height: number };
type Point = { left: number; top: number };
type Place = (anchor: DOMRect, surface: Size, viewport: Size) => Point;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const insideViewport = (start: number, size: number, viewport: number) =>
  clamp(start, SPACE_8, Math.max(SPACE_8, viewport - SPACE_8 - size));
const fits = (start: number, size: number, viewport: number) =>
  insideViewport(start, size, viewport) === start;

function belowOrAbove(anchor: DOMRect, height: number, viewport: number) {
  const below = anchor.bottom + SPACE_4;
  const above = anchor.top - SPACE_4 - height;
  const moreRoomAbove = anchor.top > viewport - anchor.bottom;
  return !fits(below, height, viewport) && moreRoomAbove ? above : below;
}

const roomBeside = (anchor: DOMRect, top: number, viewport: number) =>
  (top < anchor.top ? anchor.top - SPACE_4 : viewport - top) - SPACE_8;

const PLACEMENTS = {
  "bottom-start": (anchor, { width, height }, viewport) => ({
    left: fits(anchor.left, width, viewport.width) ? anchor.left : anchor.right - width,
    top: belowOrAbove(anchor, height, viewport.height),
  }),
  "bottom-end": (anchor, { width, height }, viewport) => ({
    left: fits(anchor.right - width, width, viewport.width) ? anchor.right - width : anchor.left,
    top: belowOrAbove(anchor, height, viewport.height),
  }),
  "bottom-center": (anchor, { width, height }, viewport) => ({
    left: anchor.left + (anchor.width - width) / 2,
    top: belowOrAbove(anchor, height, viewport.height),
  }),
  right: (anchor) => ({ left: anchor.right + SPACE_8, top: anchor.top }),
  "right-center": (anchor, { height }) => ({
    left: anchor.right + SPACE_8,
    top: anchor.top + (anchor.height - height) / 2,
  }),
} satisfies Record<string, Place>;

export type Placement = keyof typeof PLACEMENTS;

function placeBeside(anchorElement: HTMLElement, surface: HTMLElement, placement: Placement) {
  const anchor = anchorElement.getBoundingClientRect();
  surface.style.setProperty("--anchor-width", `${anchor.width}px`);
  const size = { width: surface.offsetWidth, height: surface.offsetHeight };
  const viewport = { width: document.documentElement.clientWidth, height: window.innerHeight };
  const wanted = PLACEMENTS[placement](anchor, size, viewport);
  surface.style.setProperty(
    "--anchor-room",
    `${roomBeside(anchor, wanted.top, viewport.height)}px`,
  );
  size.height = surface.offsetHeight;
  const left = insideViewport(wanted.left, size.width, viewport.width);
  const top = insideViewport(wanted.top, size.height, viewport.height);
  const nearestX = clamp(anchor.left + anchor.width / 2 - left, 0, size.width);
  const nearestY = clamp(anchor.top + anchor.height / 2 - top, 0, size.height);
  surface.style.left = `${left}px`;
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
