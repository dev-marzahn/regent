import { useLayoutEffect, type RefObject } from "react";
import { prefersReducedMotion, readMotionMs, readSpringEasing } from "./motion";

export function useSkeletonExit(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mountedAt = performance.now();
    const mountPath = location.pathname;
    return () => {
      if (prefersReducedMotion() || location.pathname !== mountPath) return;
      const delay = readMotionMs("--motion-skeleton-delay");
      const elapsed = performance.now() - mountedAt;
      if (elapsed < delay) return;
      const fadeMs = readMotionMs("--motion-effects-fast-duration");
      if (fadeMs <= 0) return;
      const progress = (elapsed - delay) / fadeMs;
      let startOpacity = 1;
      if (progress < 1) {
        const computed = parseFloat(getComputedStyle(el).opacity);
        startOpacity =
          Number.isFinite(computed) && computed > 0 && computed < 1
            ? computed
            : readSpringEasing("--motion-effects-fast-easing")(progress);
      }
      if (startOpacity <= 0) return;
      const r = el.getBoundingClientRect();
      const ghost = el.cloneNode(false) as HTMLElement;
      ghost.classList.replace("skeleton", "skeleton-out");
      ghost.dataset.skeletonExit = "true";
      ghost.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0;pointer-events:none;--skeleton-exit-from:${startOpacity}`;
      document.body.appendChild(ghost);
      const done = () => {
        clearTimeout(t);
        ghost.remove();
      };
      const t = setTimeout(done, fadeMs);
      ghost.addEventListener("animationend", done, { once: true });
    };
  }, [ref]);
}
