"use client";

import { useSyncExternalStore } from "react";
import { onLocaleChange } from "@/i18n/runtime";
import { isRightToLeft } from "@/ui/direction";

const pageIsRightToLeft = () => isRightToLeft(document.documentElement);

export function useRightToLeft(): boolean {
  return useSyncExternalStore(onLocaleChange, pageIsRightToLeft, () => false);
}
