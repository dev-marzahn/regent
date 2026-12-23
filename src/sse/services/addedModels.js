import { getCustomModels, getProviderConnections } from "@/lib/localDb";
import { getModelKind } from "@/shared/constants/models";
import { aliasesOfProvider } from "@/shared/utils/providerAliases";
import * as log from "../utils/logger.js";

export const MODEL_TEST_HEADER = "x-regent-model-test";

export async function getAddedModelIds(provider, kind) {
  try {
    const [customModels, connections] = await Promise.all([
      getCustomModels(),
      getProviderConnections({ provider, isActive: true }),
    ]);
    const listedUnder = [
      ...aliasesOfProvider(provider),
      ...connections.map((c) => c.providerSpecificData?.prefix?.trim()),
    ].filter(Boolean);

    return customModels
      .filter((m) => getModelKind(m) === kind && listedUnder.includes(m.providerAlias))
      .map((m) => String(m.id ?? "").trim())
      .filter(Boolean);
  } catch (error) {
    log.warn("MODELS", `Added ${kind} models unreadable, using built-in ones: ${error.message}`);
    return [];
  }
}
