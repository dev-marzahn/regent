export const SHA_PATTERN = /^[0-9a-f]{40}$/i;

export function normalizeSha(value) {
  const trimmed = String(value ?? "").trim();
  return SHA_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}
