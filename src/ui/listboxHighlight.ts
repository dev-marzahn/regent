import { useEffect, useRef, type PointerEvent, type RefObject } from "react";

export type Highlight = { value?: string; by: "key" | "press" | "pointer" };

export const highlightLook = ({ by }: Highlight) => (by === "key" ? "focus" : "hover");

export function usePointerMoved() {
  const last = useRef<string>(null);
  return ({ clientX, clientY }: PointerEvent) => {
    const before = last.current;
    last.current = `${clientX},${clientY}`;
    return before !== null && before !== last.current;
  };
}

export function useHighlightInView(listRef: RefObject<HTMLElement | null>, highlight: Highlight) {
  useEffect(() => {
    if (highlight.by === "pointer") return;
    listRef.current
      ?.querySelector(":is([data-focus], [data-hover])")
      ?.scrollIntoView({ block: "nearest" });
  }, [listRef, highlight]);
}
