import { PROVIDERS } from "../config/providers.js";
import {
  KIMI_ANTHROPIC_VERSION,
  KIMI_CODE_API_KEY_PREFIX,
  KIMI_PLATFORM_MODELS_URL,
  KIMI_VALIDATION_MODEL,
} from "../config/kimi.js";
import { ROLE } from "../translator/schema/roles.js";

export function isKimiPlatformApiKey(apiKey) {
  return typeof apiKey === "string" && apiKey.length > 0 && !apiKey.startsWith(KIMI_CODE_API_KEY_PREFIX);
}

export function createKimiApiKeyProbe(apiKey) {
  if (isKimiPlatformApiKey(apiKey)) {
    return {
      url: KIMI_PLATFORM_MODELS_URL,
      options: { method: "GET", headers: { "Authorization": `Bearer ${apiKey}` } },
    };
  }
  const body = JSON.stringify({
    model: KIMI_VALIDATION_MODEL,
    max_tokens: 1,
    messages: [{ role: ROLE.USER, content: "test" }],
  });
  return {
    url: PROVIDERS.kimi.baseUrl,
    options: { method: "POST", headers: { "x-api-key": apiKey, "anthropic-version": KIMI_ANTHROPIC_VERSION, "content-type": "application/json" }, body },
  };
}

export function isKimiApiKeyAccepted(status) {
  return status !== 401 && status !== 403;
}
