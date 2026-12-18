import { setModelChangeListener } from "@/lib/db/modelChanges.js";
import { getCustomModels, getProviderNodes } from "@/lib/db/index.js";

const TTL_MS = 5000;

const EMPTY = { providers: new Map(), prefixes: new Map() };
let cache = EMPTY;
let loadedAt = 0;
let reloading = null;

async function read() {
  const [customModels, nodes] = await Promise.all([getCustomModels(), getProviderNodes()]);

  const providers = new Map();
  for (const custom of Object.values(customModels || {})) {
    if (typeof custom?.providerAlias !== "string" || typeof custom?.id !== "string") continue;
    if ((custom.type ?? "llm") !== "llm") continue;
    const caps = {};
    for (const [key, value] of Object.entries(custom.caps || {})) {
      if (value === true) caps[key] = true;
    }
    if (Object.keys(caps).length === 0) continue;
    if (!providers.has(custom.providerAlias)) providers.set(custom.providerAlias, new Map());
    providers.get(custom.providerAlias).set(custom.id, caps);
  }

  const prefixes = new Map();
  for (const node of nodes || []) {
    const models = typeof node?.prefix === "string" ? providers.get(node.id) : null;
    if (models) prefixes.set(node.prefix, models);
  }

  return { providers, prefixes };
}

function refresh() {
  if (reloading) return reloading;
  reloading = read().then(
    (next) => { cache = next; loadedAt = Date.now(); reloading = null; },
    () => { loadedAt = Date.now(); reloading = null; }
  );
  return reloading;
}

export function getDeclaredCaps(provider, model) {
  if (!provider || !model) return null;
  if (Date.now() - loadedAt > TTL_MS) refresh();
  const byModel = cache.providers.get(provider) || cache.prefixes.get(provider);
  return byModel?.get(model) || null;
}

export function reloadCustomCaps() {
  return reloading ? reloading.then(() => reloadCustomCaps()) : refresh();
}

export async function installCustomCapsSource() {
  const { setCustomCapsSource } = await import("./capabilities.js");
  setModelChangeListener(reloadCustomCaps);
  setCustomCapsSource({ getDeclaredCaps });
  await refresh();
}
