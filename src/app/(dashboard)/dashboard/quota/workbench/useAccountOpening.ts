"use client";

import { useEffect, useRef } from "react";
import type { Sel } from "./viewState";

export function useAccountOpening(openedId: string | null, setSel: (next: Sel) => void) {
  const openedNameRef = useRef<HTMLHeadingElement>(null);
  const awaitedId = useRef<string | null>(null);
  useEffect(() => {
    if (openedId !== null && openedId === awaitedId.current) openedNameRef.current?.focus();
    awaitedId.current = null;
  }, [openedId]);
  const openAccount = (id: string) => {
    awaitedId.current = id;
    setSel({ kind: "account", id });
  };
  return { openedNameRef, openAccount };
}
