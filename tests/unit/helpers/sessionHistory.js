import { useMemo, useSyncExternalStore } from "react";
import { vi } from "vite-plus/test";

const ORIGIN = "http://localhost:3000";

export function createSessionHistory() {
  const listeners = new Set();
  let entries;
  let index;
  let keys = 0;

  const entry = (path) => ({ key: `entry-${++keys}`, url: new URL(path, ORIGIN).href });
  const current = () => entries[index];
  const arrive = () => {
    window.happyDOM.setURL(current().url);
    for (const listener of listeners) listener();
  };
  const traverse = (to) => {
    index = to;
    arrive();
    window.dispatchEvent(new PopStateEvent("popstate"));
  };

  const navigation = {
    entries: () => entries.map((each, i) => ({ ...each, index: i })),
    get currentEntry() {
      return { ...current(), index };
    },
    traverseTo(key) {
      const arrived = Promise.resolve();
      setTimeout(() => traverse(entries.findIndex((each) => each.key === key)));
      return { committed: arrived, finished: arrived };
    },
  };

  const router = {
    push(path) {
      entries = [...entries.slice(0, index + 1), entry(path)];
      index += 1;
      arrive();
    },
    replace(path) {
      entries = entries.with(index, { ...entry(path), key: current().key });
      arrive();
    },
  };

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useAddress = () => useSyncExternalStore(subscribe, () => current().url);

  return {
    navigation,
    router,
    visit(...paths) {
      entries = paths.map(entry);
      index = paths.length - 1;
      arrive();
      vi.stubGlobal("navigation", navigation);
    },
    trail: () =>
      entries.slice(0, index + 1).map(({ url }) => decodeURIComponent(url.slice(ORIGIN.length))),
    nextNavigation: {
      useRouter: () => router,
      usePathname: () => new URL(useAddress()).pathname,
      useSearchParams: () => {
        const address = useAddress();
        return useMemo(() => new URL(address).searchParams, [address]);
      },
    },
  };
}
