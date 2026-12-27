"use client";

import { createContext, useContext, useLayoutEffect } from "react";
import { useFlashOnChange, type Flash } from "./useFlashOnChange";

export const FlashesByRow = createContext<Map<string, Flash> | null>(null);

export function LiveHighlight({
  value,
  flashOnMount = false,
  rowId,
}: {
  value: unknown;
  flashOnMount?: boolean;
  rowId?: string;
}) {
  const flashes = useContext(FlashesByRow);
  const beforeRemount = rowId === undefined ? undefined : flashes?.get(rowId);
  const flash = useFlashOnChange(value, flashOnMount, beforeRemount);
  useLayoutEffect(() => {
    if (!flashes || rowId === undefined) return;
    flashes.set(rowId, flash);
    return () => void flashes.delete(rowId);
  }, [flashes, rowId, flash]);

  if (flash.count === 0) return null;
  return (
    <span
      key={flash.count}
      aria-hidden
      data-live-highlight={flash.count}
      className="live-highlight"
    />
  );
}
