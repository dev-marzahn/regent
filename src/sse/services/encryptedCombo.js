import { getEncryptedProviderIds } from "@/lib/db/index.js";
import {
  augmentModelsWithCapacityAdapter,
  getCapacityAdapterModels,
} from "open-sse/services/capacityAdapter.js";
import { fusionJudge } from "open-sse/services/combo.js";
import { normalizeSmartConfig } from "open-sse/services/systemoneRouter.js";
import * as log from "../utils/logger.js";
import { comboStrategyOf } from "./comboStrategy.js";
import { filterAdapterModels } from "./keyAccess.js";
import { getComboModels, getModelInfo } from "./model.js";

const anyModel = () => true;
const noModel = () => false;

export function withFallbackModels(models, request) {
  const { settings, requiredCapabilities, keyAccess, mayFallBackTo } = request;
  const candidates = augmentModelsWithCapacityAdapter(models, requiredCapabilities, settings);
  const allowed = candidates.filter((model) => models.includes(model) || mayFallBackTo(model));
  return filterAdapterModels(keyAccess, allowed, models);
}

async function modelsCalledBy(comboName, steps, request) {
  const entry = request.settings.comboStrategies?.[comboName];
  const strategy = comboStrategyOf(request.settings, comboName);
  if (strategy === "fusion") return [...steps, fusionJudge(steps, entry?.judgeModel)];
  const models = await withFallbackModels(steps, request);
  if (strategy !== "smart") return models;
  const { routerModel } = normalizeSmartConfig(entry);
  return routerModel ? [...models, routerModel] : models;
}

async function callsEncryptedModel(requested, request, isEncrypted) {
  const isCombo = await getComboModels(requested);
  const first = isCombo ? [requested] : await withFallbackModels([requested], request);
  const reachable = new Set(first);
  for (const target of reachable) {
    const steps = await getComboModels(target);
    if (steps) {
      const called = await modelsCalledBy(target, steps, request);
      called.forEach((model) => reachable.add(model));
    } else if (await isEncrypted(target)) {
      return true;
    }
  }
  return false;
}

async function readEncryptionRules(requested, request) {
  const encryptedProviders = await getEncryptedProviderIds();
  if (encryptedProviders.size === 0) return { mayFallBackTo: anyModel, inEncryptedCombo: false };
  const isEncrypted = async (model) => encryptedProviders.has((await getModelInfo(model)).provider);
  const callsOneWith = (mayFallBackTo) =>
    callsEncryptedModel(requested, { ...request, mayFallBackTo }, isEncrypted);

  if (await callsOneWith(noModel)) {
    const encryptedFallbacks = new Set();
    for (const model of getCapacityAdapterModels(request.settings)) {
      if (await isEncrypted(model)) encryptedFallbacks.add(model);
    }
    return {
      mayFallBackTo: (model) => encryptedFallbacks.has(model),
      inEncryptedCombo: true,
    };
  }
  return { mayFallBackTo: anyModel, inEncryptedCombo: await callsOneWith(anyModel) };
}

export async function encryptionRulesFor(requested, request) {
  try {
    return await readEncryptionRules(requested, request);
  } catch (error) {
    log.warn(
      "COMBO",
      `Saving no content and adding no fallback: the endpoints of "${requested}" are unreadable`,
      { error: error.name },
    );
    return { mayFallBackTo: noModel, inEncryptedCombo: true };
  }
}
