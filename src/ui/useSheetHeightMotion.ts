import { useLayoutEffect, type RefObject } from "react";
import { isFromMd } from "./breakpoints";
import { canMove, changeHeight, supportsMotion } from "./contentMotion";
import { TEXT_ENTRY } from "./useOverlay";

const FADING_PROPERTIES = new Set(["display", "opacity"]);
const isFade = (motion: Animation) =>
  motion instanceof CSSTransition && FADING_PROPERTIES.has(motion.transitionProperty);

function heightOnceStill(panel: HTMLElement) {
  const underWay = panel.getAnimations({ subtree: true }).flatMap((motion) => {
    if (isFade(motion)) return [];
    const end = Number(motion.effect?.getComputedTiming().endTime);
    return Number.isFinite(end) ? [{ motion, end, now: motion.currentTime }] : [];
  });
  for (const { motion, end } of underWay) motion.currentTime = end;
  const height = panel.offsetHeight;
  for (const { motion, now } of underWay) motion.currentTime = now;
  return height;
}

export function useSheetHeightMotion(panelRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || !supportsMotion()) return;
    let settledHeight = panel.offsetHeight;
    let motion: Animation | undefined;

    const isMoving = () => motion?.playState === "running";
    const settle = () => {
      const from = isMoving() ? panel.offsetHeight : settledHeight;
      const to = heightOnceStill(panel);
      if (to === settledHeight) return;
      motion?.cancel();
      settledHeight = to;
      return { from, to };
    };
    const move = () => {
      const change = settle();
      if (change && !isFromMd() && canMove()) motion = changeHeight(panel, change.from, change.to);
    };
    const settleWhenTyping = ({ target }: Event) => {
      if (target instanceof Element && target.matches(TEXT_ENTRY)) settle();
    };

    const contentSize = new ResizeObserver(move);
    for (const part of panel.querySelectorAll("[data-sheet-part]")) contentSize.observe(part);
    window.addEventListener("resize", settle);
    window.addEventListener("input", settleWhenTyping);
    return () => {
      window.removeEventListener("resize", settle);
      window.removeEventListener("input", settleWhenTyping);
      contentSize.disconnect();
      if (isMoving()) motion?.commitStyles();
      motion?.cancel();
    };
  }, [panelRef]);
}
