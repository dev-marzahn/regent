import { PROVIDER_ID_TO_ALIAS } from "@/shared/constants/models";
import { getProviderAlias, resolveProviderId } from "@/shared/constants/providers";

export function aliasesOfProvider(aliasOrId) {
  const providerId = resolveProviderId(aliasOrId);
  const registryAlias = PROVIDER_ID_TO_ALIAS[providerId] ?? providerId;
  return [...new Set([getProviderAlias(providerId), registryAlias, providerId])];
}
