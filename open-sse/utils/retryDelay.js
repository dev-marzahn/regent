export function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException("Request aborted", "AbortError");
}

export async function retryDelay(ms, { signal, retrySignal } = {}) {
  const cancelled = AbortSignal.any([signal, retrySignal].filter(Boolean));
  if (!cancelled.aborted) {
    await new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        cancelled.removeEventListener("abort", end);
        resolve();
      };
      const timer = setTimeout(end, ms);
      cancelled.addEventListener("abort", end);
    });
  }
  throwIfAborted(cancelled);
}
