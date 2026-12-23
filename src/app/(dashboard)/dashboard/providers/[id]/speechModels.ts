import { builtInSpeechModels } from "open-sse/config/builtInSpeechModels.js";
import { getModelKind, getModelsByProviderId } from "@/shared/constants/models";
import { getProviderAlias, getProvidersByKind } from "@/shared/constants/providers";
import { TTS_PROVIDER_CONFIG } from "@/shared/constants/ttsProviders";
import { aliasesOfProvider } from "@/shared/utils/providerAliases";

interface SpeechModel {
  id: string;
  name: string;
}

interface CustomModel extends SpeechModel {
  providerAlias: string;
  type: string;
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
  const isDisabled = ({ id }: SpeechModel) => disabledModelIds.includes(id);
  const isEnabled = (model: SpeechModel) => !isDisabled(model);

  const addedById = addedSpeechModels(providerId, customModels);
  const added = [...addedById.values()].map((model) => ({
    ...model,
    fullModel: `${model.providerAlias}/${model.id}`,
    source: "custom",
    type: "tts",
  }));
  const builtIn = firstOfEachId(builtInSpeechModels(providerId)).filter(
    (model) => !addedById.has(model.id),
  );
  const listedByRegent: SpeechModel[] = getModelsByProviderId(providerId);
  const offeredIds = new Set(listedByRegent.map((model) => model.id));
  const enabledBuiltIn = builtIn.filter(isEnabled);
  const disabled = [...added, ...builtIn].filter(isDisabled);

  return {
    customModelRows: added.filter(isEnabled),
    displayModels: enabledBuiltIn,
    disabledDisplayModels: disabled,
    disableableIds: enabledBuiltIn.map((model) => model.id).filter((id) => offeredIds.has(id)),
    restorableIds: disabled.map((model) => model.id),
  };
}

export async function saveSpeechModel(
  method: "POST" | "PATCH",
  {
    providerId,
    customModels,
    id,
    name,
  }: SpeechModel & {
    providerId: string;
    customModels: CustomModel[];
  },
): Promise<CustomModel> {
  const stored = addedSpeechModels(providerId, customModels).get(id);
  const providerAlias = stored?.providerAlias ?? getProviderAlias(providerId);
  const response = await fetch("/api/models/custom", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ providerAlias, id, type: "tts", name }),
  });
  if (!response.ok) throw new Error(`Speech model not saved (HTTP ${response.status})`);
  const { model } = (await response.json()) as { model: CustomModel };
  return model;
}
