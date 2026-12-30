import { useState } from "react";
import type { Combo, CombosApi, SmartPolicy } from "./useCombos";

const NEW_MESSAGES =
  "The router model isn't encrypted. Its provider can read the start of each new message.";
const ROUTER_READS: Record<SmartPolicy, string> = {
  smart: NEW_MESSAGES,
  "per-turn": NEW_MESSAGES,
  strict:
    "The router model isn't encrypted. Its provider can read the start of each message it checks.",
};

const storedModel = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function modelsAskedBy(combo: Combo, api: CombosApi) {
  const strategy = api.strategyOf(combo);
  const { judgeModel, routerModel } = api.settingsFor(combo);
  const judge = storedModel(judgeModel) || combo.models[0];
  const router = storedModel(routerModel);
  return {
    steps: combo.models,
    judge: strategy === "fusion" && judge ? [judge] : [],
    router: strategy === "smart" && router ? [router] : [],
  };
}

function promptsTo(models: string[], api: CombosApi) {
  const reached = new Set(models);
  const endpoints = [];
  for (const model of reached) {
    const combo = api.combos?.find(({ name }) => name === model);
    if (combo) {
      const { steps, judge, router } = modelsAskedBy(combo, api);
      for (const inside of [...steps, ...judge, ...router]) reached.add(inside);
    } else endpoints.push(api.readiness[model]);
  }
  return {
    loaded: endpoints.every((endpoint) => endpoint !== undefined),
    encrypted: endpoints.some((endpoint) => endpoint?.prompts === "encrypted"),
    readable: endpoints.some((endpoint) => endpoint?.prompts === "readable"),
  };
}

export function isEncryptedStep(step: string, api: CombosApi) {
  const { loaded, encrypted, readable } = promptsTo([step], api);
  return loaded && encrypted && !readable;
}

function whoCanRead(combo: Combo, api: CombosApi): string | undefined {
  const asked = modelsAskedBy(combo, api);
  const steps = promptsTo(asked.steps, api);
  const judge = promptsTo(asked.judge, api);
  const router = promptsTo(asked.router, api);
  const all = [steps, judge, router];
  if (!all.every(({ loaded }) => loaded)) return undefined;
  if (!all.some(({ encrypted }) => encrypted)) return "";

  const sentences: string[] = [];
  if (steps.readable)
    sentences.push(
      steps.encrypted
        ? "Only the steps with a lock are encrypted. The providers of the other steps can read the prompts they get."
        : "The steps aren't encrypted. Their providers can read the prompts they get.",
    );
  if (judge.readable)
    sentences.push(
      "The judge isn't encrypted. Its provider can read the prompts and every step's reply.",
    );
  if (router.readable) sentences.push(ROUTER_READS[api.settingsFor(combo).smartPolicy ?? "smart"]);
  return sentences.join(" ");
}

export function useEncryptionNote(combo: Combo, api: CombosApi) {
  const [lastLoaded, setLastLoaded] = useState("");
  const note = whoCanRead(combo, api) ?? lastLoaded;
  if (note !== lastLoaded) setLastLoaded(note);
  return note;
}
