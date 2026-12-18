const refresh = Symbol.for("regent.refreshModelCapabilities");

export function setModelChangeListener(listener) {
  globalThis[refresh] = listener;
}

export function modelsChanged() {
  return globalThis[refresh]?.();
}
