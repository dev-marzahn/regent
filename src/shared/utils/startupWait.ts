const LONGEST_SECONDS = 600;
const OFFERED_SECONDS = [0, 60, 120, 300, LONGEST_SECONDS];

const isWholeNumber = (value: unknown): value is number => Number.isInteger(value);

const isAccepted = (value: unknown): value is number =>
  isWholeNumber(value) && value >= 0 && value <= LONGEST_SECONDS;

export function startupWaitRefusal(nodeType: string, seconds: unknown): { error: string } | null {
  if (seconds === undefined) return null;
  if (nodeType === "custom-embedding")
    return { error: "Custom embedding providers have no startup wait" };
  if (isAccepted(seconds)) return null;
  return { error: `startupWaitSeconds must be a whole number from 0 to ${LONGEST_SECONDS}` };
}

export function effectiveStartupWait(stored: unknown): number {
  if (isAccepted(stored)) return stored;
  return isWholeNumber(stored) && stored > LONGEST_SECONDS ? LONGEST_SECONDS : 0;
}

function startupWaitLabel(seconds: number): string {
  if (seconds === 0) return "Off";
  const [count, unit] = seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `Up to ${count} ${unit}${count === 1 ? "" : "s"}`;
}

export function startupWaitOptions(saved = 0): { value: number; label: string }[] {
  return [...new Set([...OFFERED_SECONDS, saved])]
    .sort((a, b) => a - b)
    .map((seconds) => ({ value: seconds, label: startupWaitLabel(seconds) }));
}

export const STARTUP_WAIT_HINT =
  "For a server that sleeps when idle and answers 503 while it starts. Regent retries each chat request until the server is up, for at most this long. Your client has to stay connected that whole time.";
