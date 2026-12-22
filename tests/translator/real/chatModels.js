import { getModelsByProviderId } from "../../../open-sse/config/providerModels.js";
import { modelKind } from "../../../open-sse/providers/models/schema.js";

export function chatModels(providerId) {
  return getModelsByProviderId(providerId).filter((model) => modelKind(model) === "llm");
}
