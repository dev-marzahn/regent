import { prefixModel } from "@/shared/constants/brand.js";

export const providerEntry = ({ baseUrl, apiKey, models }) => ({
  baseUrl,
  apiKey,
  api: "openai-completions",
  models: models.map((id) => ({ id, name: id.split("/").pop() || id })),
});

export function connectionEntries({ baseUrl, apiKey, model, agentModels }) {
  const models = [...new Set([model, ...Object.values(agentModels).filter(Boolean)])];
  return {
    allowedModels: Object.fromEntries(models.map((id) => [prefixModel(id), {}])),
    provider: providerEntry({ baseUrl, apiKey, models }),
  };
}
