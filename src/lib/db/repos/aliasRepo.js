import { aliasesOfProvider, namesOfProvider } from "@/shared/utils/providerAliases.js";
import { modelsChanged } from "../modelChanges.js";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";
import { enableModelsInTransaction } from "./disabledModelsRepo.js";
import { getProviderNodes } from "./nodesRepo.js";

const aliasKv = makeKv("modelAliases");
const customKv = makeKv("customModels");
const mitmKv = makeKv("mitmAlias");

// modelAliases: key=alias, value=modelString
export async function getModelAliases() {
  return await aliasKv.getAll();
}

export async function setModelAlias(alias, model) {
  await aliasKv.set(alias, model);
}

export async function deleteModelAlias(alias) {
  await aliasKv.remove(alias);
}

// customModels: key=`${providerAlias}|${id}|${type}`, value=full model object
function customKey(providerAlias, id, type) {
  return `${providerAlias}|${id}|${type}`;
}

export async function getCustomModels() {
  const all = await customKv.getAll();
  return Object.values(all);
}

// Atomic upsert inside transaction to prevent duplicate races.
// Re-adding an existing model updates caps/name/transport without resetting omitted fields.
export async function addCustomModel({ providerAlias, id, type = "llm", name, caps, transport, upstreamModelId, keepDisabled = false }) {
  const k = customKey(providerAlias, id, type);
  const db = await getAdapter();
  const restoredUnder = keepDisabled ? [] : namesOfProvider(providerAlias, await getProviderNodes());
  const cleanUpstream = typeof upstreamModelId === "string" && upstreamModelId.trim()
    ? upstreamModelId.trim()
    : null;
  const result = db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
    const stored = row ? parseJson(row.value) : null;
    const model = {
      providerAlias,
      id,
      type,
      name: id,
      ...stored,
      ...(name ? { name } : {}),
      ...(caps ? { caps: { ...stored?.caps, ...caps } } : {}),
      ...(transport ? { transport } : {}),
      ...(cleanUpstream ? { upstreamModelId: cleanUpstream } : {}),
    };
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [k, stringifyJson(model)]
    );
    for (const alias of restoredUnder) enableModelsInTransaction(db, alias, [id]);
    return { added: !row, model };
  });
  await modelsChanged();
  return result;
}

// Edit an existing custom model in place. Unlike the addCustomModel upsert this
// replaces caps wholesale and a null transport clears the pinned one. `name`
// undefined keeps the stored name; an empty string resets it to the id.
// Returns the updated record, or null when the model doesn't exist.
export async function updateCustomModel({ providerAlias, id, type = "llm", name, caps, transport }) {
  const k = customKey(providerAlias, id, type);
  const db = await getAdapter();
  let updated = null;
  db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
    if (!row) return;
    const { caps: _caps, transport: _transport, ...rest } = parseJson(row.value) || {};
    updated = { ...rest, ...(name !== undefined ? { name: name || id } : {}), ...(caps ? { caps } : {}), ...(transport ? { transport } : {}) };
    db.run(`UPDATE kv SET value = ? WHERE scope = 'customModels' AND key = ?`, [stringifyJson(updated), k]);
  });
  if (updated) await modelsChanged();
  return updated;
}

export async function deleteCustomModel({ providerAlias, id, type = "llm" }) {
  const storedUnder = type === "tts" ? aliasesOfProvider(providerAlias) : [providerAlias];
  const db = await getAdapter();
  db.transaction(() => {
    for (const alias of storedUnder) {
      db.run(`DELETE FROM kv WHERE scope = 'customModels' AND key = ?`, [customKey(alias, id, type)]);
    }
  });
  await modelsChanged();
}

// mitmAlias: key=toolName, value=mappings object
export async function getMitmAlias(toolName) {
  if (toolName) {
    const v = await mitmKv.get(toolName);
    return v || {};
  }
  return await mitmKv.getAll();
}

export async function setMitmAliasAll(toolName, mappings) {
  await mitmKv.set(toolName, mappings || {});
}
