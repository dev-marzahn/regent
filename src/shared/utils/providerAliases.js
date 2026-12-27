import { PROVIDER_ID_TO_ALIAS } from "@/shared/constants/models";
import {
  getProviderAlias,
  getProviderByAlias,
  resolveProviderId,
} from "@/shared/constants/providers";

export function aliasesOfProvider(aliasOrId) {
  const providerId = resolveProviderId(aliasOrId);
  const registryAlias = PROVIDER_ID_TO_ALIAS[providerId] ?? providerId;
  return [...new Set([getProviderAlias(providerId), registryAlias, providerId])];
}

export function namesOfProvider(name, customProviders) {
  if (getProviderByAlias(name)) return aliasesOfProvider(name);

  const hasOwnPrefix = ({ prefix }) =>
    Boolean(prefix) &&
    !getProviderByAlias(prefix) &&
    customProviders.filter((other) => other.prefix === prefix).length === 1;

  const provider = customProviders.find(
    (candidate) => candidate.id === name || (candidate.prefix === name && hasOwnPrefix(candidate)),
  );
  if (!provider) return [name];
  return hasOwnPrefix(provider) ? [provider.id, provider.prefix] : [provider.id];
}
