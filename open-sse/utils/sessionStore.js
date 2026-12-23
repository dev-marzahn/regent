import { MEMORY_CONFIG } from "../config/runtimeConfig.js";

const isExpired = (entry) => Date.now() - entry.lastUsed > MEMORY_CONFIG.sessionTtlMs;

export class SessionStore {
  #entriesByLastUse = new Map();
  #maxEntries;

  constructor(maxEntries) {
    this.#maxEntries = maxEntries;
  }

  get(key) {
    this.#removeExpired();
    const entry = this.#entriesByLastUse.get(key);
    if (!entry || isExpired(entry)) return undefined;
    this.#storeAsNewest(key, entry.value);
    return entry.value;
  }

  set(key, value) {
    this.#removeExpired();
    this.#storeAsNewest(key, value);
    if (this.#entriesByLastUse.size > this.#maxEntries) this.#removeOldest();
  }

  getOrCreate(key, createValue) {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    const created = createValue();
    this.set(key, created);
    return created;
  }

  deleteValue(value) {
    let removed = false;
    for (const [key, entry] of this.#entriesByLastUse) {
      if (entry.value === value) removed = this.#entriesByLastUse.delete(key);
    }
    return removed;
  }

  clear() {
    this.#entriesByLastUse.clear();
  }

  #storeAsNewest(key, value) {
    this.#entriesByLastUse.delete(key);
    this.#entriesByLastUse.set(key, { value, lastUsed: Date.now() });
  }

  #removeOldest() {
    this.#entriesByLastUse.delete(this.#entriesByLastUse.keys().next().value);
  }

  #removeExpired() {
    for (const [key, entry] of this.#entriesByLastUse) {
      if (!isExpired(entry)) return;
      this.#entriesByLastUse.delete(key);
    }
  }
}
