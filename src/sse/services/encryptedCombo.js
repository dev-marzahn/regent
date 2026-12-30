import { getEncryptedProviderIds } from "@/lib/db/index.js";
import { augmentModelsWithCapacityAdapter } from "open-sse/services/capacityAdapter.js";
import { fusionJudge } from "open-sse/services/combo.js";
import { normalizeSmartConfig } from "open-sse/services/systemoneRouter.js";
import * as log from "../utils/logger.js";
import { comboStrategyOf } from "./comboStrategy.js";
import { filterAdapterModels } from "./keyAccess.js";
import { getComboModels, getModelInfo } from "./model.js";

function withFallbackAdapters(models, { settings, requiredCapabilities, keyAccess }) {
  const augmented = augmentModelsWithCapacityAdapter(models, requiredCapabilities, settings);
  return filterAdapterModels(keyAccess, augmented, models);
}

async function modelsCalledBy(comboName, steps, request) {
  const entry = request.settings.comboStrategies?.[comboName];
  const strategy = comboStrategyOf(request.settings, comboName);
  if (strategy === "fusion") return [...steps, fusionJudge(steps, entry?.judgeModel)];
  const models = await withFallbackAdapters(steps, request);
  if (strategy !== "smart") return models;
  const { routerModel } = normalizeSmartConfig(entry);
  return routerModel ? [...models, routerModel] : models;
}

async function callsEncryptedModel(requested, request) {
  const encryptedProviders = await getEncryptedProviderIds();
  if (encryptedProviders.size === 0) return false;
  const isCombo = await getComboModels(requested);
  const first = isCombo ? [requested] : await withFallbackAdapters([requested], request);
  const reachable = new Set(first);
  for (const target of reachable) {
    const steps = await getComboModels(target);
    if (steps) {
      const called = await modelsCalledBy(target, steps, request);
      called.forEach((model) => reachable.add(model));
    } else if (encryptedProviders.has((await getModelInfo(target)).provider)) {
      return true;
    }
  }
  return false;
}

export async function mayCallEncryptedEndpoint(requested, request) {
  try {
    return await callsEncryptedModel(requested, request);
  } catch (error) {
    log.warn("COMBO", `Saving no content: the endpoints of "${requested}" are unreadable`, {
      error: error.name,
    });
    return true;
  }
}
