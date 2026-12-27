export interface CustomModel {
  providerAlias: string;
  id: string;
  type: string;
  name: string;
}

interface CustomModelDraft {
  providerAlias: string;
  id: string;
  type: string;
  name?: string;
  caps?: Record<string, boolean>;
  transport?: string;
  keepDisabled?: boolean;
}

export const ADD_FAILED = "Couldn't add the model. Try again.";

export async function saveCustomModel(
  method: "POST" | "PATCH",
  draft: CustomModelDraft,
): Promise<CustomModel> {
  const response = await fetch("/api/models/custom", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!response.ok) throw new Error(`Custom model not saved (HTTP ${response.status})`);
  const { model } = (await response.json()) as { model: CustomModel };
  return model;
}
