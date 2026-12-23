import { useSyncExternalStore } from "react";

export const FROM_MD = "(min-width: 48rem)";

function onCrossingMd(onChange: () => void) {
  const query = window.matchMedia(FROM_MD);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export const isFromMd = () => window.matchMedia(FROM_MD).matches;

export const useFromMd = () => useSyncExternalStore(onCrossingMd, isFromMd, () => false);
