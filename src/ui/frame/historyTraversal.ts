import { useEffect } from "react";

let lastTraversedTo: string | undefined;

const currentEntryKey = () => window.navigation?.currentEntry?.key;

function noteTraversal({ navigationType }: NavigationCurrentEntryChangeEvent) {
  if (navigationType === "traverse") lastTraversedTo = currentEntryKey();
}

export function useHistoryTraversals() {
  useEffect(() => {
    const { navigation } = window;
    navigation?.addEventListener("currententrychange", noteTraversal);
    return () => navigation?.removeEventListener("currententrychange", noteTraversal);
  }, []);
}

export function arrivedByTraversal() {
  const key = currentEntryKey();
  return key !== undefined && key === lastTraversedTo;
}
