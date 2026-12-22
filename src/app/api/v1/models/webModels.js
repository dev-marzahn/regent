import { AI_PROVIDERS, getProviderAlias } from "@/shared/constants/providers";
import { chatSearchCredentialError } from "open-sse/handlers/search/chatSearch.js";

const SEARCH_API_PARAMS = [
  "query",
  "max_results",
  "country",
  "language",
  "time_range",
  "domain_filter",
  "search_type",
];
const CHAT_SEARCH_INFO = { params: ["query", "max_results"], searchTypes: ["web"] };

export function webSearchInfo(provider) {
  if (provider?.searchConfig) {
    const { searchTypes, maxMaxResults, requiredOptions } = provider.searchConfig;
    return {
      params: SEARCH_API_PARAMS,
      searchTypes,
      maxResults: maxMaxResults,
      required: requiredOptions,
    };
  }
  return provider?.searchViaChat ? CHAT_SEARCH_INFO : null;
}

function isUsable(provider, connections) {
  if (provider.noAuth) return provider.searchConfig?.trustBaseUrl !== false;
  return connections.some(
    (connection) =>
      [provider.id, provider.credentialFallback].includes(connection.provider) &&
      !chatSearchCredentialError(provider.id, connection),
  );
}

function webModel(provider, kind, name) {
  const alias = getProviderAlias(provider.id);
  return { id: `${alias}/${name}`, object: "model", kind, owned_by: alias };
}

export function listWebModels(kindFilter, connections) {
  return Object.values(AI_PROVIDERS)
    .filter((provider) => isUsable(provider, connections))
    .flatMap((provider) => {
      const search = webSearchInfo(provider);
      return [
        search && {
          ...webModel(provider, "webSearch", "search"),
          searchTypes: search.searchTypes,
        },
        provider.fetchConfig && webModel(provider, "webFetch", "fetch"),
      ].filter((model) => model && kindFilter.includes(model.kind));
    });
}
