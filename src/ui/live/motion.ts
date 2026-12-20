export const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function readMotionMs(token: `--motion-${string}`): number {
  if (typeof document === "undefined") return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? (raw.endsWith("ms") || !raw.endsWith("s") ? n : n * 1000) : 0;
}

export function readSpringEasing(token: `--motion-${string}-easing`): (t: number) => number {
  if (typeof document === "undefined") return (t) => t;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const stops = /^linear\((.+)\)$/.exec(raw)?.[1].split(",").map(Number).filter(Number.isFinite);
  if (!stops || stops.length < 2) return (t) => t;
  const last = stops.length - 1;
  return (t) => {
    const pos = Math.min(1, Math.max(0, t)) * last;
    const i = Math.min(last - 1, Math.floor(pos));
    return stops[i] + (stops[i + 1] - stops[i]) * (pos - i);
  };
}
