export const isAnthropicCompatible = (provider) =>
  typeof provider === "string" && provider.startsWith("anthropic-compatible-");
