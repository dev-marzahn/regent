import { builtInSpeechModels } from "open-sse/config/builtInSpeechModels.js";
import { getModelKind, getModelsByProviderId } from "@/shared/constants/models";
import {
  AI_PROVIDERS,
  MEDIA_PROVIDER_KINDS,
  getProvidersByKind,
  isAnthropicCompatibleProvider,
  isCustomEmbeddingProvider,
  isOpenAICompatibleProvider,
} from "@/shared/constants/providers";
import { aliasesOfProvider } from "@/shared/utils/providerAliases";
import type { MediaKind } from "../../media-providers/workbench/model";
import { buildProviders } from "../model";
import type { CustomModel } from "./saveCustomModel";
import { takesSpeechModels } from "./speechModels";

interface ListedModel {
  id: string;
  name?: string;
  kind?: string;
  type?: string;
}

const CHAT = "llm";
const KINDS_WITHOUT_MODELS = ["webSearch", "webFetch"];
const BUILT_IN_ON_PROVIDERS_PAGE = new Set(buildProviders([], []).map(({ id }) => id));

function isOnProvidersPage(providerId: string): boolean {
  return (
    BUILT_IN_ON_PROVIDERS_PAGE.has(providerId) ||
    isOpenAICompatibleProvider(providerId) ||
    isAnthropicCompatibleProvider(providerId)
  );
}

function hasMediaPage(providerId: string, kind: string): boolean {
  if (isCustomEmbeddingProvider(providerId)) return kind === "embedding";
  return getProvidersByKind(kind).some((provider) => provider.id === providerId);
}

export function hasModelsSection(providerId: string, kind: string): boolean {
  return kind === "tts" ? takesSpeechModels(providerId) : !KINDS_WITHOUT_MODELS.includes(kind);
}

function pagesWithModels(providerId: string): string[] {
  const mediaPages = MEDIA_PROVIDER_KINDS.map(({ id }) => id).filter(
    (kind) => hasMediaPage(providerId, kind) && hasModelsSection(providerId, kind),
  );
  return isOnProvidersPage(providerId) ? [CHAT, ...mediaPages] : mediaPages;
}

function transcribesWithoutModel(providerId: string): boolean {
  return AI_PROVIDERS[providerId]?.sttConfig?.format === "codex-transcribe";
}

export function canAddModelsOn(page: string, providerId: string): boolean {
  return page !== "stt" || !transcribesWithoutModel(providerId);
}

function takesTranscriptionModels(providerId: string): boolean {
  return (
    hasMediaPage(providerId, "stt") &&
    canAddModelsOn("stt", providerId) &&
    isOnProvidersPage(providerId)
  );
}

export function takesModelsOfKind(providerId: string, kind: string): boolean {
  if (kind === "stt") return takesTranscriptionModels(providerId);
  return kind === "tts" ? takesSpeechModels(providerId) : true;
}

function nameOnItsPage(providerId: string, model: CustomModel): string {
  if (model.type === "tts") return model.name;
  const builtInRow = (getModelsByProviderId(providerId) as ListedModel[]).find(
    (listed) => listed.id === model.id && getModelKind(listed) === model.type,
  );
  return builtInRow?.name ?? model.name;
}

export function whereAddedModelIs(
  provider: { id: string; name: string },
  model: CustomModel,
  page: MediaKind,
): string {
  const name = nameOnItsPage(provider.id, model);
  return `Added ${name}. It's on ${provider.name}'s ${page.short} page in Media Providers.`;
}

export function disabledModelIdsOn(
  page: string,
  {
    providerId,
    providerAlias,
    listedModels,
    loadedCustomModels,
    disabledModelIds,
  }: {
    providerId: string;
    providerAlias: string;
    listedModels: ListedModel[];
    loadedCustomModels: CustomModel[] | null;
    disabledModelIds: string[];
  },
): string[] {
  const aliases = [...aliasesOfProvider(providerId), providerAlias];
  const knownModels: ListedModel[] = [
    ...(loadedCustomModels ?? []).filter((model) => aliases.includes(model.providerAlias)),
    ...listedModels,
    ...getModelsByProviderId(providerId),
    ...builtInSpeechModels(providerId).map(({ id }) => ({ id, kind: "tts" })),
  ];
  const pages = pagesWithModels(providerId);
  const takesUnplacedModels = page === CHAT ? pages.includes(CHAT) : !pages.includes(CHAT);

  const isOnThisPage = (id: string) => {
    const kinds = knownModels
      .filter((model) => model.id === id)
      .map((model) => getModelKind(model) ?? CHAT);
    if (kinds.includes(page)) return true;
    const isUnplaced = loadedCustomModels !== null && !kinds.some((kind) => pages.includes(kind));
    return isUnplaced && takesUnplacedModels;
  };

  const inPageOrder = new Set([...knownModels.map(({ id }) => id), ...disabledModelIds]);
  return [...inPageOrder].filter((id) => disabledModelIds.includes(id) && isOnThisPage(id));
}
