const READER_INPUT = ["wheel", "pointerdown", "keydown"] as const;

export function whenReaderActs(act: () => void, signal: AbortSignal) {
  for (const input of READER_INPUT)
    window.addEventListener(input, act, { signal, capture: true, passive: true });
}
