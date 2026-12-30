import type { KeyProblem } from "@/shared/hooks/usePublicKey";
import type { ProviderNode, ProviderNodeSettings } from "./providerNode";

type SaveResult = { node: ProviderNode } | { keyProblem: KeyProblem } | { error: string };
type SaveAnswer = { node?: ProviderNode; keyProblem?: KeyProblem; error?: string };

const UNANSWERED =
  "Regent didn't answer, so the change may not be saved. Reload the page to check.";

export async function saveProviderNode(
  settings: ProviderNodeSettings,
  id?: string,
): Promise<SaveResult> {
  try {
    const res = await fetch(id ? `/api/provider-nodes/${id}` : "/api/provider-nodes", {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    const { node, keyProblem, error } = (await res.json()) as SaveAnswer;
    if (node) return { node };
    if (keyProblem) return { keyProblem };
    return { error: error || UNANSWERED };
  } catch {
    return { error: UNANSWERED };
  }
}
