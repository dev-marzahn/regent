import { isDeepStrictEqual } from "node:util";
import { DEFAULT_PLUGINS } from "@/shared/constants/coworkPlugins";
import { readOwned, readServerIdentity, recogniseConnection } from "../ownedValues.js";
import { REGENT_ENV_KEYS } from "./claudeEnv.js";

const { transport, url } = DEFAULT_PLUGINS.find((plugin) => plugin.name === "exa");
export const EXA_SERVER = { type: transport, url };
export const EXA_SLOT = "mcpServers.exa";

const LAUNCHER_TIMEOUT_MS = "600000";
const ENV_SLOT = "env.";

export function settingsValues({ hasCompletedOnboarding, env }) {
  const envValues = Object.entries(env ?? {}).map(([key, value]) => [ENV_SLOT + key, value]);
  return { hasCompletedOnboarding, ...Object.fromEntries(envValues) };
}

export function removeSettingsValues(settings, owned) {
  for (const slot of Object.keys(owned)) {
    if (slot.startsWith(ENV_SLOT)) delete settings.env[slot.slice(ENV_SLOT.length)];
    else delete settings[slot];
  }
  if (settings.env && Object.keys(settings.env).length === 0) delete settings.env;
}

function recognisedSettings(env, connection) {
  const isRecognised = (key) => {
    if (key === "ANTHROPIC_AUTH_TOKEN") return connection.key;
    if (key === "API_TIMEOUT_MS") return connection.address && env[key] === LAUNCHER_TIMEOUT_MS;
    return connection.address;
  };
  const keys = REGENT_ENV_KEYS.filter((key) => Object.hasOwn(env, key) && isRecognised(key));
  return Object.fromEntries(keys.map((key) => [ENV_SLOT + key, env[key]]));
}

export async function readOwnedClaudeValues(
  { settingsFile, settings, mcpFile, mcpConfig },
  request,
) {
  const exa = mcpConfig.mcpServers?.exa;
  const recordedSettings = readOwned(settingsFile, settingsValues(settings));
  const recordedMcp = readOwned(mcpFile, { [EXA_SLOT]: exa });
  if (recordedSettings) return { settings: recordedSettings, mcp: recordedMcp ?? {} };

  const env = settings.env ?? {};
  const connection = recogniseConnection({
    address: env.ANTHROPIC_BASE_URL,
    key: env.ANTHROPIC_AUTH_TOKEN,
    ...(await readServerIdentity(request)),
  });
  const recognisedMcp =
    connection.address && isDeepStrictEqual(exa, EXA_SERVER) ? { [EXA_SLOT]: exa } : {};
  return {
    settings: recognisedSettings(env, connection),
    mcp: recordedMcp ?? recognisedMcp,
  };
}
