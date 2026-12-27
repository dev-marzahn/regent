import { fadeIn, isShown, leave, slide } from "./contentMotion";
import { isRightToLeft } from "./direction";
import { stripIdentity } from "./leavingSurface";

const PARTS = ":scope > :not(.ui-list-group), :scope > .ui-list-group > *";
const EMPTY_LINE = "[data-list-message]";

type PartKey = string | HTMLElement;
type Highlight = { mark: HTMLElement; count: string | undefined; time: CSSNumberish | null };
type Part = { el: HTMLElement; box: DOMRect; opacity: string; highlight: Highlight | null };

const slides = new WeakMap<HTMLElement, Animation>();

const isEmptyLine = (el: HTMLElement) =>
  el.matches(EMPTY_LINE) || el.querySelector(EMPTY_LINE) !== null;

const keyOf = (el: HTMLElement): PartKey => el.dataset.id ?? (isEmptyLine(el) ? EMPTY_LINE : el);

const elementsOf = (list: HTMLElement) =>
  new Map<PartKey, HTMLElement>(
    [...list.querySelectorAll<HTMLElement>(PARTS)].map((el) => [keyOf(el), el]),
  );

function highlightOf(el: HTMLElement): Highlight | null {
  const mark = el.querySelector<HTMLElement>("[data-live-highlight]");
  if (!mark) return null;
  const [running] = mark.getAnimations();
  return { mark, count: mark.dataset.liveHighlight, time: running?.currentTime ?? null };
}

const measure = (el: HTMLElement): Part => ({
  el,
  box: el.getBoundingClientRect(),
  opacity: getComputedStyle(el).opacity,
  highlight: highlightOf(el),
});

const sameParts = (before: Map<PartKey, Part>, after: Map<PartKey, HTMLElement>) => {
  const elements = [...after.values()];
  return (
    before.size === after.size && [...before.values()].every(({ el }, i) => el === elements[i])
  );
};

const HEIGHT_ROUNDING_PX = 0.5;

const sameHeights = (parts: Map<PartKey, Part>) =>
  [...parts.values()].every(
    ({ el, box }) => Math.abs(el.getBoundingClientRect().height - box.height) < HEIGHT_ROUNDING_PX,
  );

const sizeOf = ({ offsetWidth, offsetHeight, clientWidth }: HTMLElement) => ({
  offsetWidth,
  offsetHeight,
  clientWidth,
});
type ListSize = ReturnType<typeof sizeOf>;

const isRewrapped = (before: ListSize, after: ListSize) =>
  after.offsetWidth !== before.offsetWidth ||
  (after.offsetHeight !== before.offsetHeight && after.clientWidth !== before.clientWidth);

const isInView = (view: DOMRect, { box }: Part) =>
  box.height > 0 && box.bottom > view.top && box.top < view.bottom;

function continueHighlight(from: Highlight | null, to: Highlight | null) {
  if (!from || !to || from.count !== to.count) return;
  for (const motion of to.mark.getAnimations()) {
    if (from.time === null) motion.finish();
    else motion.currentTime = from.time;
  }
}

function leaveInPlace(backdrop: HTMLElement, { el, box, opacity }: Part) {
  const leaving = el.isConnected ? (el.cloneNode(true) as HTMLElement) : el;
  const view = backdrop.getBoundingClientRect();
  const start = isRightToLeft(backdrop) ? view.right - box.right : box.left - view.left;
  stripIdentity(leaving);
  Object.assign(leaving.style, {
    insetInlineStart: `${start}px`,
    top: `${box.top - view.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  backdrop.append(leaving);
  leave(leaving, opacity, "effects-default");
}

function playListChange(list: HTMLElement, backdrop: HTMLElement, before: Map<PartKey, Part>) {
  const view = list.getBoundingClientRect();
  const gone = new Map(before);
  for (const { el } of before.values()) slides.get(el)?.cancel();
  const after = [...elementsOf(list)].map(([key, el]) => ({ key, part: measure(el) }));

  for (const { key, part } of after) {
    const old = before.get(key);
    if (old) continueHighlight(old.highlight, part.highlight);
    const way = old ? old.box.top - part.box.top : Infinity;
    if (!old || Math.abs(way) > view.height) {
      if (isInView(view, part)) fadeIn(part.el, "effects-default");
      continue;
    }
    gone.delete(key);
    if (!isInView(view, old) && !isInView(view, part)) continue;
    if (way !== 0) slides.set(part.el, slide(part.el, `0 ${way}px`, "0 0", "spatial-default"));
    if (part.el !== old.el) fadeIn(part.el, "effects-default", old.opacity);
  }
  for (const part of gone.values()) if (isInView(view, part)) leaveInPlace(backdrop, part);
}

export function captureListChange(list: HTMLElement | null, backdrop: HTMLElement | null) {
  if (!list || !backdrop || !isShown(list)) return null;
  const before = new Map([...elementsOf(list)].map(([key, el]) => [key, measure(el)]));
  const size = sizeOf(list);
  return () => {
    if (!isShown(list)) return;
    const rowChangedHeight = !isRewrapped(size, sizeOf(list)) && !sameHeights(before);
    if (rowChangedHeight || !sameParts(before, elementsOf(list)))
      playListChange(list, backdrop, before);
  };
}

export function scrollToPlace(row: HTMLElement, behavior: ScrollBehavior) {
  const moving = slides.get(row);
  const time = moving?.playState === "running" ? moving.currentTime : null;
  if (moving && time !== null)
    moving.currentTime = moving.effect?.getComputedTiming().endTime ?? time;
  row.scrollIntoView({ block: "nearest", behavior });
  if (moving && time !== null) moving.currentTime = time;
}
