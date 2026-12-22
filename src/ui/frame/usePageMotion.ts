import { useLayoutEffect, useRef, type RefObject } from "react";
import { canMove, fadeIn, isShown, slide } from "../contentMotion";
import { destinationOf, placeOf } from "./nav";

const isFilled = (content: HTMLElement) =>
  [...content.querySelectorAll<HTMLElement>(":scope > *")].some(isShown);

function onceFilled(content: HTMLElement, play: () => void) {
  if (isFilled(content)) return play();
  const observer = new MutationObserver(() => {
    if (!isFilled(content)) return;
    observer.disconnect();
    play();
  });
  observer.observe(content, { childList: true, subtree: true, attributeFilter: ["style"] });
  return () => observer.disconnect();
}

function enterPage(page: HTMLElement, from: number, to: number) {
  if (from >= 0 && to >= 0) {
    const start = to > from ? "0 var(--space-24)" : "0 calc(var(--space-24) * -1)";
    slide(page, start, "0 0", "spatial-default");
  }
  fadeIn(page, "effects-default");
}

export function usePageMotion(
  pageRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  pathname: string,
) {
  const destination = destinationOf(pathname);
  const shown = useRef(destination);

  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = destination;
    const page = pageRef.current;
    const content = contentRef.current;
    if (!page || !content || from === destination || !canMove()) return;
    return onceFilled(content, () => enterPage(page, placeOf(from), placeOf(destination)));
  }, [pageRef, contentRef, destination]);
}
