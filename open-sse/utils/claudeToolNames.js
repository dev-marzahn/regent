import { PROVIDERS } from "../config/providers.js";

export function splitToolNameMap(provider, toolNameMap) {
  const renamedForClaudeCode =
    PROVIDERS[provider]?.quirks?.cloakToolsOnOAuth === true &&
    [...(toolNameMap ?? [])].some(([sentName, originalName]) => sentName !== originalName);

  return renamedForClaudeCode
    ? { claudeToolNames: toolNameMap, otherToolNames: null }
    : { claudeToolNames: null, otherToolNames: toolNameMap };
}
