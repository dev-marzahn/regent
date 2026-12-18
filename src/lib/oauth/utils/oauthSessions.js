export function createSessionStore({ ttlMs }) {
  const entries = new Map();

  function live(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (Date.now() - entry.createdAt > ttlMs) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  function pruneExpired() {
    for (const key of entries.keys()) live(key);
  }

  return {
    register(key, data) {
      pruneExpired();
      const entry = { ...data, status: "pending", createdAt: Date.now() };
      entries.set(key, entry);
      return entry;
    },
    get(key) {
      return key ? live(key) : null;
    },
    claim(key) {
      const entry = key ? live(key) : null;
      if (!entry || entry.status !== "pending") return null;
      entry.status = "exchanging";
      return entry;
    },
    release(entry) {
      entry.status = "pending";
    },
    consume(key) {
      const entry = key ? live(key) : null;
      if (entry) entries.delete(key);
      return entry;
    },
    clear(key) {
      entries.delete(key);
    },
    clearAll() {
      entries.clear();
    },
    openCount() {
      pruneExpired();
      let open = 0;
      for (const entry of entries.values()) {
        if (entry.status === "pending" || entry.status === "exchanging") open += 1;
      }
      return open;
    },
  };
}
