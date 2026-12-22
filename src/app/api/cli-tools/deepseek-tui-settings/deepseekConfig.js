import { parseTOML } from "confbox";
import { assertConfigValue } from "../configText.js";

const isOpenai = (provider) => provider === "openai";
export const REGENT_SLOTS = {
  paths: {
    address: ["providers", "openai", "base_url"],
    key: ["providers", "openai", "api_key"],
    model: ["providers", "openai", "model"],
  },
  selectionSlots: [{ path: ["provider"], goesWith: "address", couldBeRegents: isOpenai }],
};

export const parseTomlOrNull = (content) => {
  try {
    return parseTOML(content);
  } catch {
    return null;
  }
};

export const parseExistingToml = (content) => {
  const config = parseTomlOrNull(content);
  if (config) return config;
  const error = new Error("~/.deepseek/config.toml is not valid TOML; fix or remove it first");
  error.status = 409;
  throw error;
};

export const applyRegentConfig = (config, baseUrl, apiKey, model) => {
  const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
  const providers =
    config.providers && typeof config.providers === "object" ? config.providers : {};
  const openai = providers.openai && typeof providers.openai === "object" ? providers.openai : {};
  const next = {
    ...openai,
    base_url: assertConfigValue(normalizedBaseUrl, "Base URL"),
    model: assertConfigValue(model, "Model"),
  };
  if (apiKey) next.api_key = assertConfigValue(apiKey, "API key");
  else delete next.api_key;
  config.provider = "openai";
  config.providers = { ...providers, openai: next };
  return config;
};
