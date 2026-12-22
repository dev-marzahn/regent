const { isDeepStrictEqual } = require("node:util");
const { setCompactModel } = require("./claudeCompact");
const { REGENT_ENV_KEYS } = require("./claudeEnv");
const { recogniseSetup } = require("./ownedSlots");
const { decideOwned, readOwned, readSetupRecord } = require("./ownedValues");

const EXA_SERVER = { type: "http", url: "https://mcp.exa.ai/mcp" };
const EXA_SLOT = "mcpServers.exa";

const LAUNCHER_TIMEOUT_MS = "600000";
const ENV_SLOT = "env.";
const envSlot = (key) => ENV_SLOT + key;

function settingsValues({ hasCompletedOnboarding, env }) {
  const envValues = Object.entries(env ?? {}).map(([key, value]) => [envSlot(key), value]);
  return { hasCompletedOnboarding, ...Object.fromEntries(envValues) };
}

function disconnectSettings(settings, owned) {
  if (settings.env) setCompactModel(settings, "");
  for (const slot of Object.keys(owned)) {
    if (slot.startsWith(ENV_SLOT)) delete settings.env[slot.slice(ENV_SLOT.length)];
    else delete settings[slot];
  }
  if (settings.env && Object.keys(settings.env).length === 0) delete settings.env;
}

function disconnectExa(mcpConfig) {
  delete mcpConfig.mcpServers.exa;
  if (Object.keys(mcpConfig.mcpServers).length === 0) delete mcpConfig.mcpServers;
}

function recognisedSettings(env, connection) {
  const isRecognised = (key) => {
    if (key === "ANTHROPIC_AUTH_TOKEN") return connection.key;
    if (key === "API_TIMEOUT_MS") return connection.address && env[key] === LAUNCHER_TIMEOUT_MS;
    return connection.address;
  };
  const keys = REGENT_ENV_KEYS.filter((key) => Object.hasOwn(env, key) && isRecognised(key));
  return Object.fromEntries(keys.map((key) => [envSlot(key), env[key]]));
}

const recogniseClaude = ({ env }, identity) =>
  recogniseSetup({ address: env?.ANTHROPIC_BASE_URL, key: env?.ANTHROPIC_AUTH_TOKEN }, identity);

function readOwnedSettings(file, settings, { dataDir, identity }) {
  const connection = recogniseClaude(settings, identity);
  const recognised = recognisedSettings(settings.env ?? {}, connection);
  return decideOwned({ dataDir, file, values: settingsValues(settings), connection, recognised });
}

function readOwnedClaudeValues({ settingsFile, settings, mcpFile, mcpConfig }, owner) {
  const exa = mcpConfig.mcpServers?.exa;
  const recordedMcp = readOwned(owner.dataDir, mcpFile, { [EXA_SLOT]: exa });
  const connection = recogniseClaude(settings, owner.identity);
  const { isStale } = readSetupRecord(owner.dataDir, settingsFile, connection.setup);
  const recognisedMcp =
    isStale && connection.address && isDeepStrictEqual(exa, EXA_SERVER) ? { [EXA_SLOT]: exa } : {};
  return {
    settings: readOwnedSettings(settingsFile, settings, owner),
    mcp: recordedMcp ?? recognisedMcp,
  };
}

module.exports = {
  EXA_SERVER,
  EXA_SLOT,
  envSlot,
  settingsValues,
  disconnectSettings,
  disconnectExa,
  readOwnedSettings,
  readOwnedClaudeValues,
};
