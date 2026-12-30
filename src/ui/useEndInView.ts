import { useEffect, useRef } from "react";
import { canMove } from "./contentMotion";
import { whenReaderActs } from "./whenReaderActs";

export function useEndInView(message: string | null) {
  const viewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !message) return;
    const moves = canMove();
    const scrollToEnd = () =>
      view.scrollTo({ top: view.scrollHeight, behavior: moves ? "smooth" : "instant" });
    const growth = new ResizeObserver(scrollToEnd);
    const following = new AbortController();
    const stopFollowing = () => {
      following.abort();
      growth.disconnect();
    };
    for (const part of [view, ...view.children]) growth.observe(part);
    whenReaderActs(stopFollowing, following.signal);
    const arriving = moves ? view.getAnimations({ subtree: true }) : [];
    void Promise.allSettled(arriving.map(({ finished }) => finished)).then(() => {
      if (following.signal.aborted) return;
      stopFollowing();
      scrollToEnd();
    });
    return stopFollowing;
  }, [message]);

  return viewRef;
}
