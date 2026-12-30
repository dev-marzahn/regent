import { isAnthropicCompatible } from "../providers/anthropicCompatible.js";
import { isOpenAICompatible } from "../services/provider.js";
import { retryDelay } from "../utils/retryDelay.js";

const SHORTEST_USEFUL_WAIT_SECONDS = 3;
const MAX_STARTUP_WAIT_SECONDS = 600;
const SHORTEST_DELAY_MS = 2000;
const LONGEST_DELAY_MS = 5000;

export function startupWaitMsOf(provider, credentials) {
  if (!isOpenAICompatible(provider) && !isAnthropicCompatible(provider)) return 0;
  const seconds = credentials?.providerSpecificData?.startupWaitSeconds;
  if (!Number.isInteger(seconds) || seconds <= 0) return 0;
  const waitSeconds = Math.max(SHORTEST_USEFUL_WAIT_SECONDS, seconds);
  return Math.min(waitSeconds, MAX_STARTUP_WAIT_SECONDS) * 1000;
}

export class StartupWait {
  #endsAt = null;

  async allowsRetry(unavailable, waitMs, { signal, retrySignal, log }) {
    this.#endsAt ??= Date.now() + waitMs;
    const remainingMs = this.#endsAt - Date.now();
    const delayMs = Math.min(LONGEST_DELAY_MS, Math.max(SHORTEST_DELAY_MS, remainingMs / 2));
    if (delayMs > remainingMs) return false;

    log?.debug?.("RETRY", `status 503, startup wait has ${Math.round(remainingMs / 1000)}s left`);
    try {
      await retryDelay(delayMs, { signal, retrySignal });
    } catch (aborted) {
      releaseBody(unavailable);
      throw aborted;
    }
    if (Date.now() > this.#endsAt) return false;
    releaseBody(unavailable);
    return true;
  }
}

function releaseBody(response) {
  response.body?.cancel().catch(() => {});
}
