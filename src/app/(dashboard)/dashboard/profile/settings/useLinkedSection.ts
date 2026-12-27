import { useEffect, type RefObject } from "react";
import { arrivedByTraversal } from "@/ui/frame/historyTraversal";

const READER_INPUT = ["wheel", "pointerdown", "keydown"] as const;

function isScrolledTo(section: HTMLElement, scroller: HTMLElement) {
  const before = scroller.scrollTop;
  section.scrollIntoView();
  const arrived = scroller.scrollTop === before;
  scroller.scrollTop = before;
  return arrived;
}

function holdUntilReaderActs(section: HTMLElement, scroller: HTMLElement, sections: HTMLElement) {
  let heldAt = scroller.scrollTop;
  const growth = new ResizeObserver(() => {
    section.scrollIntoView();
    heldAt = scroller.scrollTop;
  });
  const listeners = new AbortController();
  const release = () => {
    growth.disconnect();
    listeners.abort();
    scroller.style.overflowAnchor = "";
  };
  const releaseIfReaderScrolled = () => {
    if (scroller.scrollTop !== heldAt) release();
  };

  scroller.style.overflowAnchor = "none";
  growth.observe(sections);
  const { signal } = listeners;
  scroller.addEventListener("scroll", releaseIfReaderScrolled, { signal });
  for (const input of READER_INPUT)
    window.addEventListener(input, release, { signal, capture: true, passive: true });
  return release;
}

export function useLinkedSection(sectionsRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const section = document.getElementById(window.location.hash.slice(1));
    const scroller = section?.closest("main");
    const sections = sectionsRef.current;
    if (!section || !scroller || !sections) return;
    if (arrivedByTraversal() || !isScrolledTo(section, scroller)) return;
    return holdUntilReaderActs(section, scroller, sections);
  }, [sectionsRef]);
}
