import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { canMove, spring } from "./contentMotion";

type SpaceChange = { motion: Animation; from: number; to: number };

function captureAncestorScroll(el: HTMLElement) {
  const scrolled: { ancestor: HTMLElement; top: number }[] = [];
  for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement)
    if (ancestor.scrollTop) scrolled.push({ ancestor, top: ancestor.scrollTop });
  return () => {
    for (const { ancestor, top } of scrolled) ancestor.scrollTo({ top, behavior: "instant" });
  };
}

function spaceAddedBy(note: HTMLElement, parent: HTMLElement) {
  const next = note.nextElementSibling;
  const startOfWhatIsBelow = () => {
    const { top, bottom } = parent.getBoundingClientRect();
    return (next ? next.getBoundingClientRect().top : bottom) - top;
  };
  const restoreScroll = captureAncestorScroll(note);
  const withNote = startOfWhatIsBelow();
  note.style.position = "fixed";
  const withoutNote = startOfWhatIsBelow();
  note.style.position = "";
  restoreScroll();
  return Math.max(0, withNote - withoutNote);
}

function spaceUnderWay({ motion, from, to }: SpaceChange) {
  const progress = motion.effect?.getComputedTiming().progress;
  return progress == null ? null : from + (to - from) * progress;
}

function changeSpace(note: HTMLElement, fullSpace: number, from: number, open: boolean) {
  const margin = Number.parseFloat(getComputedStyle(note).marginBlockEnd);
  const cutPerPixel = fullSpace && Math.min(1, note.offsetHeight / fullSpace);
  const taking = (space: number) => ({
    marginBlockEnd: `${margin - (fullSpace - space)}px`,
    clipPath: fullSpace ? `inset(0 0 ${(fullSpace - space) * cutPerPixel}px)` : "none",
  });
  const to = open ? fullSpace : 0;
  const motion = note.animate([taking(from), taking(to)], {
    ...spring("spatial-default"),
    fill: open ? "none" : "forwards",
  });
  return { motion, from, to };
}

export function useNoteMotion(open: boolean, onGone?: () => void) {
  const noteRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(open);
  const change = useRef<SpaceChange>(null);
  const reportGone = useEffectEvent(() => onGone?.());

  useLayoutEffect(() => {
    const note = noteRef.current;
    const parent = note?.parentElement;
    if (!note || !parent || wasOpen.current === open) return;
    wasOpen.current = open;
    const underWay = change.current && spaceUnderWay(change.current);
    change.current?.motion.cancel();
    change.current = null;
    if (!canMove()) {
      if (!open) reportGone();
      return;
    }
    const fullSpace = spaceAddedBy(note, parent);
    if (open && fullSpace === 0) return;
    const from = underWay ?? (open ? 0 : fullSpace);
    const started = changeSpace(note, fullSpace, from, open);
    if (!open) started.motion.onfinish = () => reportGone();
    change.current = started;
  }, [open]);

  return noteRef;
}
