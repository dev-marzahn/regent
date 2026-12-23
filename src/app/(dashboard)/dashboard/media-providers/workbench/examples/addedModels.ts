import { useEffect, useState } from "react";
import { PROVIDER_ID_TO_ALIAS, getModelKind } from "@/shared/constants/models";
import { getProviderAlias } from "@/shared/constants/providers";

interface AddedModel {
  id: string;
  name?: string;
  type: string;
  providerAlias: string;
}

async function fetchAddedModels(signal: AbortSignal) {
  const response = await fetch("/api/models/custom", { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Added models unreadable (HTTP ${response.status})`);
  const { models = [] } = (await response.json()) as { models?: AddedModel[] };
  return models;
}

export function useAddedModels(providerId: string, kind: "stt" | "tts"): AddedModel[] {
  const [models, setModels] = useState<AddedModel[]>([]);

  useEffect(() => {
    let latest = new AbortController();
    const load = () => {
      latest.abort();
      latest = new AbortController();
      const { signal } = latest;
      const keepWhatIsListed = () => {};
      fetchAddedModels(signal).then((loaded) => {
        if (!signal.aborted) setModels(loaded);
      }, keepWhatIsListed);
    };
    load();
    window.addEventListener("focus", load);
    window.addEventListener("customModelChanged", load);
    return () => {
      latest.abort();
      window.removeEventListener("focus", load);
      window.removeEventListener("customModelChanged", load);
    };
  }, []);

  const storedUnder = [
    providerId,
    getProviderAlias(providerId),
    (PROVIDER_ID_TO_ALIAS as Record<string, string>)[providerId],
  ];
  return models.filter((m) => getModelKind(m) === kind && storedUnder.includes(m.providerAlias));
}
