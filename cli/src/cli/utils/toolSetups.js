const { isDeepStrictEqual } = require("node:util");
const { PROVIDER_KEYS, deleteProviderKeys, hasProviderPrefix, pickProvider } = require("./brand");
const { removeSlot, trackSlots } = require("./ownedSlots");
const { pickValues } = require("./ownedValues");
const { editVscodeSettings } = require("./vscodeSettings");

const KILO_ENTRY = "openai-compatible";
const KILO_VSCODE_ENTRY = "kilocode.customProvider";

const KILO_AUTH = {
  slots: [
    { path: [KILO_ENTRY, "apiKey"], goesWith: "key" },
    { path: [KILO_ENTRY, "baseUrl"], goesWith: "address" },
    { path: [KILO_ENTRY, "model"], goesWith: "address" },
  ],
  setupIn: (auth) => ({ address: auth[KILO_ENTRY]?.baseUrl, key: auth[KILO_ENTRY]?.apiKey }),
};

const KILO_VSCODE = {
  slots: [
    { path: [KILO_VSCODE_ENTRY, "apiKey"], goesWith: "key" },
    { path: [KILO_VSCODE_ENTRY, "baseURL"], goesWith: "address" },
    { path: [KILO_VSCODE_ENTRY, "name"], goesWith: "address" },
    { path: ["kilocode.defaultModel"], goesWith: "address" },
  ],
  setupIn: (settings) => ({
    address: settings[KILO_VSCODE_ENTRY]?.baseURL,
    key: settings[KILO_VSCODE_ENTRY]?.apiKey,
  }),
};

const KILO_VSCODE_KEYS = [...new Set(KILO_VSCODE.slots.map(({ path: [key] }) => key))];

function editKiloVscode(text, settings) {
  return editVscodeSettings(text, {
    set: pickValues(settings, (key) => KILO_VSCODE_KEYS.includes(key)),
    remove: KILO_VSCODE_KEYS.filter((key) => !Object.hasOwn(settings, key)),
  });
}

function disconnectKiloAuth(auth, tracked) {
  const removed = tracked.removeOwned();
  if (removed.length === 0 && !pickProvider(auth)) return false;
  const remaining = Object.keys(auth[KILO_ENTRY] ?? {});
  const isOnlyType = remaining.every((field) => field === "type");
  if (removed.length > 0 && isOnlyType) delete auth[KILO_ENTRY];
  deleteProviderKeys(auth);
  return true;
}

const CLINE_MODES = ["actModeApiProvider", "planModeApiProvider"];
const CLINE_ENDPOINT_SLOTS = [
  { path: ["openAiBaseUrl"], goesWith: "address" },
  { path: ["openAiModelId"], goesWith: "address" },
  { path: ["planModeOpenAiModelId"], goesWith: "address" },
];
const CLINE_SECRET_SLOTS = [{ path: ["openAiApiKey"], goesWith: "key" }];

function trackClineState({ dataDir, file, state, connection }) {
  const track = (slots) => trackSlots({ dataDir, file, config: state, slots, connection });
  const endpoint = track(CLINE_ENDPOINT_SLOTS);
  const choseOtherProvider = (mode) => state[mode] !== undefined && state[mode] !== "openai";
  const addedModes = track(
    CLINE_MODES.filter((mode) => !choseOtherProvider(mode)).map((mode) => ({ path: [mode] })),
  );
  return {
    connect({ baseUrl, model }) {
      for (const mode of CLINE_MODES) state[mode] = "openai";
      state.openAiBaseUrl = baseUrl;
      state.openAiModelId = model;
      state.planModeOpenAiModelId = model;
      return { ...endpoint.claimWritten(), ...addedModes.claimWritten() };
    },
    disconnect() {
      const removed = endpoint.removeOwned();
      if (!removed.includes("openAiBaseUrl")) return removed.length > 0;
      addedModes.removeOwned();
      for (const mode of CLINE_MODES) if (state[mode] === "openai") state[mode] = "cline";
      return true;
    },
  };
}

const hasOnlyModel = (role) => Object.keys(role ?? {}).join() === "model";

const CODEX_CONFIG = {
  slots: [
    { path: ["model"], goesWith: "address" },
    { path: ["agents", "default_subagent_model"], goesWith: "address" },
    { path: ["agents", "subagent"], goesWith: "address", couldBeRegents: hasOnlyModel },
  ],
  connectionIn: (config) => ({ address: PROVIDER_KEYS.includes(config.model_provider) }),
};

const CODEX_AUTH = {
  slots: [
    { path: ["OPENAI_API_KEY"], goesWith: "key" },
    { path: ["auth_mode"], goesWith: "key", couldBeRegents: (mode) => mode === "apikey" },
  ],
  setupIn: (auth) => ({ key: auth?.OPENAI_API_KEY }),
};

function disconnectCodexConfig(config, tracked) {
  tracked.removeOwned();
  if (PROVIDER_KEYS.includes(config.model_provider)) delete config.model_provider;
  for (const key of PROVIDER_KEYS) removeSlot(config, ["model_providers", key]);
}

const OPENCODE_EXPLORER_ROLE = {
  description: "Fast explorer subagent for codebase exploration",
  mode: "subagent",
};
const OPENCODE_MODEL = {
  path: ["model"],
  goesWith: "address",
  couldBeRegents: (model) => model === "",
  isRegents: hasProviderPrefix,
  restores: true,
};
const OPENCODE_EXPLORER_MODEL = {
  path: ["agent", "explorer", "model"],
  isRegents: hasProviderPrefix,
  restores: true,
};

function trackOpencode({ dataDir, file, config }) {
  const connection = { address: pickProvider(config.provider) !== undefined };
  const slots = [OPENCODE_MODEL, OPENCODE_EXPLORER_MODEL];
  const tracked = trackSlots({ dataDir, file, config, slots, connection });
  const clearModel = () => tracked.removeOwned([OPENCODE_MODEL]);
  const removeExplorer = () => {
    const removed = tracked.removeOwned([OPENCODE_EXPLORER_MODEL]);
    const isRegentsRole = isDeepStrictEqual(config.agent?.explorer, OPENCODE_EXPLORER_ROLE);
    if (removed.length > 0 && isRegentsRole) removeSlot(config, ["agent", "explorer"]);
  };
  return {
    clearModel,
    removeExplorer,
    selectModels({ model, explorerModel }) {
      if (model) config.model = model;
      if (explorerModel) {
        const explorer = config.agent?.explorer ?? OPENCODE_EXPLORER_ROLE;
        config.agent = { ...config.agent, explorer: { ...explorer, model: explorerModel } };
      }
    },
    disconnect() {
      clearModel();
      removeExplorer();
      for (const key of PROVIDER_KEYS) removeSlot(config, ["provider", key]);
    },
    claims: () => ({ owned: tracked.claimWritten(), replaced: tracked.claimReplaced() }),
  };
}

module.exports = {
  trackOpencode,
  KILO_ENTRY,
  KILO_VSCODE_ENTRY,
  KILO_AUTH,
  KILO_VSCODE,
  KILO_VSCODE_KEYS,
  editKiloVscode,
  disconnectKiloAuth,
  CLINE_SECRET_SLOTS,
  trackClineState,
  CODEX_CONFIG,
  CODEX_AUTH,
  disconnectCodexConfig,
};
