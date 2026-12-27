import { builtInSpeechModels } from "open-sse/config/builtInSpeechModels.js";
import { getModelKind, getModelsByProviderId } from "@/shared/constants/models";
import { getProviderAlias, getProvidersByKind } from "@/shared/constants/providers";
import { TTS_PROVIDER_CONFIG } from "@/shared/constants/ttsProviders";
import { aliasesOfProvider } from "@/shared/utils/providerAliases";
import type { CustomModel } from "./saveCustomModel";

interface SpeechModel {
  id: string;
  name: string;
}

const SPEECH_SETTINGS: Record<string, { hasModelSelector?: boolean; sendsNoModel?: boolean }> =
  TTS_PROVIDER_CONFIG;

export function takesSpeechModels(providerId: string): boolean {
  const hasSpeechPage = getProvidersByKind("tts").some((provider) => provider.id === providerId);
  const { hasModelSelector = false, sendsNoModel = false } = SPEECH_SETTINGS[providerId] ?? {};
  return hasSpeechPage && hasModelSelector && !sendsNoModel;
}

function firstOfEachId(models: SpeechModel[]): SpeechModel[] {
  const ids = models.map((model) => model.id);
  return models.filter((model, index) => ids.indexOf(model.id) === index);
}

function addedSpeechModels(providerId: string, customModels: CustomModel[]) {
  const aliases = aliasesOfProvider(providerId);
  const added = customModels.filter(
    (model) => aliases.includes(model.providerAlias) && getModelKind(model) === "tts",
  );
  return new Map(added.map((model) => [model.id, model]));
}

export function listSpeechModels({
  providerId,
  customModels,
  disabledModelIds,
}: {
  providerId: string;
  customModels: CustomModel[];
  disabledModelIds: string[];
}) {
  const isEnabled = ({ id }: SpeechModel) => !disabledModelIds.includes(id);

  const addedById = addedSpeechModels(providerId, customModels);
  const added = [...addedById.values()].map((model) => ({
    ...model,
    fullModel: `${model.providerAlias}/${model.id}`,
    source: "custom",
    type: "tts",
  }));
  const enabledBuiltIn = firstOfEachId(builtInSpeechModels(providerId)).filter(
    (model) => !addedById.has(model.id) && isEnabled(model),
  );
  const listedByRegent: SpeechModel[] = getModelsByProviderId(providerId);
  const offeredIds = new Set(listedByRegent.map((model) => model.id));

  return {
    customModelRows: added.filter(isEnabled),
    displayModels: enabledBuiltIn,
    disableableIds: enabledBuiltIn.map((model) => model.id).filter((id) => offeredIds.has(id)),
  };
}

export function speechModelAlias(
  providerId: string,
  customModels: CustomModel[],
  id: string,
): string {
  const stored = addedSpeechModels(providerId, customModels).get(id);
  return stored?.providerAlias ?? getProviderAlias(providerId);
}
