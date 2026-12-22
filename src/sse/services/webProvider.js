import { getProviderByAlias } from "@/shared/constants/providers.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";

export function resolveWebProvider(requested, capability) {
  const [name, ...suffix] = requested.split("/");
  const servesCapability = suffix.length === 0 || suffix.join("/") === capability;
  const provider = servesCapability ? getProviderByAlias(name) : null;
  if (provider) return { provider };

  log.warn(capability.toUpperCase(), "Unknown provider", { provider: requested });
  return {
    refusal: errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown provider: ${requested}`),
  };
}
