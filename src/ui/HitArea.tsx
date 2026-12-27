export function HitArea() {
  return (
    <span
      aria-hidden
      data-hit-area
      className="absolute top-1/2 left-1/2 min-h-[max(100%,var(--ui-target))] min-w-[max(100%,var(--ui-target))] -translate-x-1/2 -translate-y-1/2"
    />
  );
}
