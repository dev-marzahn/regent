"use client";

import { startTransition, useCallback, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";

const KEEP_SCROLL = { scroll: false };

function entryBehind() {
  if (!("navigation" in window)) return undefined;
  const { currentEntry } = window.navigation;
  return currentEntry ? window.navigation.entries()[currentEntry.index - 1] : undefined;
}

function arrivesAt({ key }: NavigationHistoryEntry) {
  const routerFollowed = new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  const { committed, finished } = window.navigation.traverseTo(key);
  return Promise.all([committed, finished, routerFollowed]).then(
    () => true,
    () => false,
  );
}

export function useWorkbenchHistory(detailParams: readonly string[]) {
  const router = useRouter();
  const params = useSearchParams();
  const onTheWayTo = useRef<string | null>(null);
  useEffect(
    () => () => {
      onTheWayTo.current = null;
    },
    [params],
  );

  const goTo = useCallback(
    (address: string) => {
      const here = new URL(window.location.href);
      const target = new URL(address, here);
      onTheWayTo.current = target.href;
      const showsDetail = ({ searchParams }: URL) =>
        detailParams.some((name) => searchParams.has(name));
      const isList = (url: URL) => url.pathname === target.pathname && !showsDetail(url);

      if (!showsDetail(here) && showsDetail(target)) {
        router.push(address, KEEP_SCROLL);
        return;
      }
      const behind = showsDetail(here) && !showsDetail(target) ? entryBehind() : undefined;
      if (!behind?.url || !isList(new URL(behind.url))) {
        router.replace(address, KEEP_SCROLL);
        return;
      }
      startTransition(async () => {
        if ((await arrivesAt(behind)) && window.location.href !== target.href)
          router.replace(address, KEEP_SCROLL);
      });
    },
    [router, detailParams],
  );

  const closeDeleted = useCallback(
    (detailParam: string, id: string) => {
      const open = new URL(onTheWayTo.current ?? window.location.href);
      if (open.searchParams.get(detailParam) !== id) return;
      for (const name of detailParams) open.searchParams.delete(name);
      goTo(`${open.pathname}${open.search}`);
    },
    [goTo, detailParams],
  );

  return { goTo, closeDeleted };
}
