const MOST_OPEN_PER_FEED = 16;
const openPlaces = (globalThis[Symbol.for("regent.openStreams")] ??= new Map());

export function takeStreamPlace(feed) {
  const taken = openPlaces.get(feed) ?? new Set();
  if (taken.size >= MOST_OPEN_PER_FEED) return null;
  const place = Symbol(feed);
  openPlaces.set(feed, taken.add(place));
  return () => taken.delete(place);
}

export const refuseStream = () => new Response("Too many live streams", { status: 429 });

export function whenClientLeaves(signal, cleanup) {
  if (signal.aborted) cleanup();
  else signal.addEventListener("abort", cleanup, { once: true });
}
