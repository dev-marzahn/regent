const REFUSED = "Couldn't save the account. Try again.";
const UNANSWERED = "Regent didn't answer, so the change may not be saved. Try again.";

async function refusalReason(response: Response): Promise<string> {
  const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof answer?.error === "string" && answer.error ? answer.error : REFUSED;
}

export async function saveConnection(
  id: string,
  changes: Record<string, unknown>,
): Promise<string | null> {
  try {
    const response = await fetch(`/api/providers/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changes),
    });
    return response.ok ? null : await refusalReason(response);
  } catch {
    return UNANSWERED;
  }
}
