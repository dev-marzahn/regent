import { FORMATS } from "../translator/formats.js";

export const KIMI_CODE_API_KEY_PREFIX = "sk-kimi-";
export const KIMI_PLATFORM_BASE_URL = "https://api.moonshot.ai";
export const KIMI_PLATFORM_ENDPOINTS = {
  [FORMATS.OPENAI]: `${KIMI_PLATFORM_BASE_URL}/v1/chat/completions`,
  [FORMATS.CLAUDE]: `${KIMI_PLATFORM_BASE_URL}/anthropic/v1/messages`,
  [FORMATS.OPENAI_RESPONSES]: `${KIMI_PLATFORM_BASE_URL}/v1/responses`,
};
export const KIMI_PLATFORM_MODELS_URL = `${KIMI_PLATFORM_BASE_URL}/v1/models`;
export const KIMI_VALIDATION_MODEL = "kimi-latest";
export const KIMI_ANTHROPIC_VERSION = "2023-06-01";
