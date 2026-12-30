export const comboStrategyOf = (settings, comboName) =>
  settings.comboStrategies?.[comboName]?.fallbackStrategy || settings.comboStrategy || "fallback";
