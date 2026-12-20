"use client";

import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion, readMotionMs, readSpringEasing } from "./motion";

export function LiveNumber({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  useEffect(() => {
    const from = current.current;
    const duration = readMotionMs("--motion-effects-default-duration");
    if (from === value || duration <= 0 || prefersReducedMotion()) {
      current.current = value;
      setShown(value);
      return;
    }
    const ease = readSpringEasing("--motion-effects-default-easing");
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const next = t < 1 ? Math.round(from + (value - from) * ease(t)) : value;
      current.current = next;
      setShown(next);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <>
      <span aria-hidden="true">{shown.toLocaleString()}</span>
      <span className="sr-only" aria-live="polite">
        {value.toLocaleString()}
      </span>
    </>
  );
}
