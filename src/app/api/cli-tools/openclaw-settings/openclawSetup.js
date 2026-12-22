import { removeSlot, trackSlots } from "../ownedSlots.js";
import {
  PROVIDER_KEY,
  PROVIDER_KEYS,
  hasProviderPrefix,
  prefixModel,
} from "@/shared/constants/brand.js";

const DEFAULT_MODEL = "default";

const isObject = (value) => value !== null && typeof value === "object";
export const primaryModel = (model) => (isObject(model) ? model.primary : model);

export const agentsOf = (settings) => settings.agents?.list ?? [];
export const agentDirsOf = (settings) => [
  ...new Set(
    agentsOf(settings)
      .map((agent) => agent.agentDir)
      .filter(Boolean),
  ),
];

function uniqueAgentSlot({ id }, index, agents) {
  const earlierWithSameId = agents.slice(0, index).filter((agent) => agent.id === id);
  return `agent:${earlierWithSameId.length}:${id}`;
}

const agentModelHolders = (settings) =>
  agentsOf(settings)
    .filter((agent) => agent.id)
    .map((agent, index, agents) => ({
      slot: uniqueAgentSlot(agent, index, agents),
      holder: agent,
      root: agent,
      path: ["model"],
    }));

const modelHolders = (settings) => [
  {
    slot: DEFAULT_MODEL,
    holder: settings.agents?.defaults,
    root: settings,
    path: ["agents", "defaults", "model"],
  },
  ...agentModelHolders(settings),
];

function writePrimary({ holder, root, path }, primary) {
  const hasPrimaryField = isObject(holder?.model);
  if (primary === undefined) removeSlot(root, hasPrimaryField ? [...path, "primary"] : path);
  else if (hasPrimaryField) holder.model.primary = primary;
  else holder.model = primary;
}

function writePrimaries(settings, primaries) {
  for (const place of modelHolders(settings)) writePrimary(place, primaries[place.slot]);
}

function trackPrimaries(file, settings) {
  const primaries = Object.fromEntries(
    modelHolders(settings).map(({ slot, holder }) => [slot, primaryModel(holder?.model)]),
  );
  const slots = Object.keys(primaries).map((slot) => ({
    path: [slot],
    isRegents: hasProviderPrefix,
    restores: true,
  }));
  return { primaries, tracked: trackSlots({ file, config: primaries, slots, connection: {} }) };
}

export function removeProvider(config, providersPath) {
  for (const key of PROVIDER_KEYS) removeSlot(config, [...providersPath, key]);
}

function removeEntries(settings) {
  removeProvider(settings, ["models", "providers"]);
  const allowedModels = Object.keys(settings.agents?.defaults?.models ?? {});
  for (const model of allowedModels.filter(hasProviderPrefix)) {
    removeSlot(settings, ["agents", "defaults", "models", model]);
  }
}

export const providerEntry = ({ baseUrl, apiKey, models }) => ({
  baseUrl,
  apiKey,
  api: "openai-completions",
  models: models.map((id) => ({ id, name: id.split("/").pop() || id })),
});

export function connectSettings(file, settings, { baseUrl, apiKey, model, agentModels }) {
  const { primaries, tracked } = trackPrimaries(file, settings);
  tracked.removeOwned();
  removeEntries(settings);

  primaries[DEFAULT_MODEL] = prefixModel(model);
  for (const { slot, holder } of agentModelHolders(settings)) {
    if (agentModels[holder.id]) primaries[slot] = prefixModel(agentModels[holder.id]);
  }
  const models = [...new Set([model, ...Object.values(agentModels).filter(Boolean)])];

  settings.agents ??= {};
  const defaults = (settings.agents.defaults ??= {});
  defaults.model ??= {};
  defaults.models = {
    ...defaults.models,
    ...Object.fromEntries(models.map((id) => [prefixModel(id), {}])),
  };
  settings.models ??= {};
  settings.models.providers = {
    ...settings.models.providers,
    [PROVIDER_KEY]: providerEntry({ baseUrl, apiKey, models }),
  };
  writePrimaries(settings, primaries);
  return { owned: tracked.claimWritten(), replaced: tracked.claimReplaced() };
}

export function disconnectSettings(file, settings) {
  const { primaries, tracked } = trackPrimaries(file, settings);
  tracked.removeOwned();
  writePrimaries(settings, primaries);
  removeEntries(settings);
}
