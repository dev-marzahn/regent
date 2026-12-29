export function eventInLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return undefined;
  try {
    return JSON.parse(trimmed.slice("data:".length));
  } catch {
    return undefined;
  }
}
