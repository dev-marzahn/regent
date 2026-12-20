"use client";

import { useFlashOnChange } from "./useFlashOnChange";

export function LiveHighlight({
  value,
  flashOnMount = false,
}: {
  value: unknown;
  flashOnMount?: boolean;
}) {
  const flash = useFlashOnChange(value, flashOnMount);
  if (flash === 0) return null;
  return <span key={flash} aria-hidden data-live-highlight={flash} className="live-highlight" />;
}
