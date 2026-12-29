"use client";

import { createContext, useContext, useLayoutEffect, useState } from "react";
import type { QuotaAccount } from "./useQuota";

export const HoldAccounts = createContext<(held: boolean) => void>(() => {});

export function useHeldAccounts(latest: QuotaAccount[]) {
  const [held, setHeld] = useState(false);
  const [shown, setShown] = useState(latest);
  if (!held && shown !== latest) setShown(latest);
  return [shown, setHeld] as const;
}

export function useHoldAccountsWhile(listOpen: boolean) {
  const holdAccounts = useContext(HoldAccounts);
  useLayoutEffect(() => {
    if (!listOpen) return;
    holdAccounts(true);
    return () => holdAccounts(false);
  }, [listOpen, holdAccounts]);
}
