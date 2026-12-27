import { useState } from "react";
import type { Result } from "@/ui";
import { ADD_FAILED, saveCustomModel } from "./saveCustomModel";

interface ListEntry {
  id?: string;
  name?: string;
  model?: string;
}

interface ListAnswer {
  models?: (ListEntry | null)[];
  error?: string;
  warning?: string;
}

interface ImportedModel {
  id: string;
  name?: string;
}

interface ImportSource {
  connectionId: string;
  providerAlias: string;
  onSaved: () => Promise<void>;
}

const ADD = { did: "Added", couldNot: "Couldn't add", oneFailed: ADD_FAILED };
const UPDATE = {
  did: "Updated",
  couldNot: "Couldn't update",
  oneFailed: "Couldn't update the model. Try again.",
};

const LIST_FAILED = "Couldn't fetch the models. Try again.";
const QODER_PREFIX = /^(qoder-cn|qoder)\//;

async function fetchList(
  connectionId: string,
): Promise<{ models: ImportedModel[] } | { failure: string }> {
  const answer: ListAnswer = await fetch(`/api/providers/${connectionId}/models`)
    .then((response) => response.json())
    .catch(() => ({}));
  const failure = answer.error || answer.warning;
  if (failure || !answer.models) return { failure: failure || LIST_FAILED };

  const byId = new Map<string, ImportedModel>();
  for (const entry of answer.models) {
    const id = entry?.id || entry?.name || entry?.model;
    if (id) byId.set(id, { id, name: entry?.name });
  }
  return { models: [...byId.values()] };
}

async function countSaved(providerAlias: string, models: ImportedModel[]): Promise<number> {
  let saved = 0;
  for (const model of models) {
    const isSaved = await saveCustomModel("POST", {
      ...model,
      providerAlias,
      type: "llm",
      keepDisabled: true,
    }).then(
      () => true,
      () => false,
    );
    if (isSaved) saved += 1;
  }
  return saved;
}

function outcomeOf(
  saved: number,
  failed: number,
  { did, couldNot, oneFailed }: typeof ADD,
): Result {
  if (saved === 0) {
    const text = failed === 1 ? oneFailed : `${couldNot} the models. Try again.`;
    return { tone: "danger", text };
  }
  const done = `${did} ${saved} ${saved === 1 ? "model" : "models"}.`;
  if (failed === 0) return { tone: "success", text: done };
  return { tone: "warning", text: `${done} ${couldNot} ${failed}. Try again.` };
}

async function importModels(
  { connectionId, providerAlias, onSaved }: ImportSource,
  wording: typeof ADD,
  pick: (listed: ImportedModel[]) => ImportedModel[],
): Promise<Result> {
  const list = await fetchList(connectionId);
  if ("failure" in list) return { tone: "danger", text: list.failure };
  if (list.models.length === 0) return { tone: "info", text: "No models returned" };

  const picked = pick(list.models);
  if (picked.length === 0) {
    return { tone: "info", text: "All models already exist, no new models added" };
  }
  const saved = await countSaved(providerAlias, picked);
  if (saved > 0) await onSaved();
  return outcomeOf(saved, picked.length - saved, wording);
}

export function addNewModels(source: ImportSource, shownIds: string[]): Promise<Result> {
  return importModels(source, ADD, (listed) =>
    listed.filter(({ id }) => !shownIds.includes(id)).map(({ id }) => ({ id })),
  );
}

export function updateQoderModels(source: ImportSource): Promise<Result> {
  return importModels(source, UPDATE, (listed) =>
    listed.map(({ id, name }) => {
      const bareId = id.replace(QODER_PREFIX, "");
      return { id: bareId, name: name || bareId };
    }),
  );
}

export function useModelImport() {
  const [note, setNote] = useState<Result | null>(null);
  const [importing, setImporting] = useState(false);

  const runImport = async (startImport: () => Promise<Result>) => {
    setNote(null);
    setImporting(true);
    try {
      setNote(await startImport());
    } finally {
      setImporting(false);
    }
  };

  return { note, setNote, importing, runImport };
}
