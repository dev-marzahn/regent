/**
 * Per-tool config writers for `regent connect`. File layout and keys mirror
 * the dashboard routes in src/app/api/cli-tools/<tool>-settings/route.js so a
 * tool configured here looks identical to one applied from the dashboard.
 *
 * Each tool: { id, name, paths(), apply(ctx) → string[] written, reset() → string[] touched }
 * Optional: route + serverModel(data) to inherit the server's model; needsModel: false
 * for tools that discover models themselves (omp).
 * ctx: { baseUrl (origin, no /v1), apiKey, model, claudeModels: { envKey: model } }
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const {
  DISPLAY_NAME,
  PROVIDER_KEY,
  LEGACY_PROVIDER_KEY,
  PROVIDER_KEYS,
  pickProvider,
  deleteProviderKeys,
  hasProviderPrefix,
  prefixModel,
} = require("../utils/brand");
const { getRuntimeNodeModules } = require("../../../hooks/sqliteRuntime");
const { currentDataDir } = require("../utils/appDir");
const claudeOwned = require("../utils/claudeOwned");
const droidModels = require("../utils/droidModels");
const { removeRegentCredential } = require("../utils/ompAgentDb");
const { recogniseSetup, removeSlot, trackSlots } = require("../utils/ownedSlots");
const { claimWritten, saveOwned } = require("../utils/ownedValues");
const toolSetups = require("../utils/toolSetups");
const { vscodeUserDir } = require("../utils/vscodePaths");
const { decodeVscodeSettings, editVscodeSettings, parseVscodeSettings } = require("../utils/vscodeSettings");

const home = () => os.homedir();
const v1 = (baseUrl) => (baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`);
const isStr = (v) => typeof v === "string" && v.length > 0;

// Drop trailing commas (JSONC) outside string literals, so values like "a,}" survive.
function stripTrailingCommas(text) {
  return text.replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (m, str, tail) => str ?? tail);
}

function readJson(file) {
  try {
    return JSON.parse(stripTrailingCommas(fs.readFileSync(file, "utf8")));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`Cannot parse ${file}: ${err.message}`);
  }
}

function readIfParsable(file) {
  try {
    return readJson(file);
  } catch {
    return null;
  }
}

// Files hold the API key → owner-only (0600) on POSIX; no-op on Windows.
const SECRET_MODE = 0o600;

// Rewrite an existing file on reset (no backup, existing mode kept).
function rewriteFile(file, content) {
  fs.writeFileSync(file, content, { mode: SECRET_MODE });
  saveOwned(currentDataDir(), file, {});
}

const toJson = (data) => JSON.stringify(data, null, 2);

function editConfig(file, config, disconnect, stringify = toJson) {
  if (!config) return [];
  const connected = stringify(config);
  disconnect(config);
  const remaining = stringify(config);
  if (remaining === connected) return [];
  rewriteFile(file, remaining);
  return [file];
}

async function cleanEach(cleanups) {
  const outcomes = await Promise.allSettled(cleanups.map(async (clean) => clean()));
  const cleaned = outcomes.flatMap(({ value }) => value ?? []);
  const failures = outcomes.flatMap(({ reason }) => reason ?? []);
  if (failures.length === 0) return cleaned;
  const reasons = failures.map(({ message }) => message);
  if (cleaned.length > 0) reasons.push(`Removed ${DISPLAY_NAME} settings from ${cleaned.join(", ")}`);
  throw new Error(reasons.join(". "), { cause: failures[0] });
}

// One-time backup of the user's file before we first touched it, then write.
// A backup taken under the legacy name (.bak-9router) counts as already done.
function writeFile(file, content, owned = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = `${file}.bak-${PROVIDER_KEY}`;
  const hasBackup = PROVIDER_KEYS.some((k) => fs.existsSync(`${file}.bak-${k}`));
  if (fs.existsSync(file) && !hasBackup) {
    fs.copyFileSync(file, backup);
    fs.chmodSync(backup, SECRET_MODE);
  }
  writeSecretFile(file, content);
  saveOwned(currentDataDir(), file, owned);
}

function writeSecretFile(file, content) {
  fs.writeFileSync(file, content, { mode: SECRET_MODE });
  fs.chmodSync(file, SECRET_MODE); // mode above only applies when creating
}

const writeJson = (file, data, owned) => writeFile(file, toJson(data), owned);

const identityOf = ({ baseUrl, apiKey }) => ({
  ownAddresses: [baseUrl].filter(isStr),
  ownKeys: [apiKey].filter(isStr),
});
const track = (file, config, slots, connection) =>
  trackSlots({ dataDir: currentDataDir(), file, config, slots, connection });
const trackSetup = (file, config, { slots, setupIn }, server) =>
  track(file, config, slots, recogniseSetup(setupIn(config), identityOf(server)));

// confbox (TOML/YAML) is ESM-only; loaded lazily so other tools don't need it.
async function toml() {
  return import("confbox");
}

// ── Claude Code ─────────────────────────────────────────────────────────────
const CLAUDE_MODELS = [
  { flag: "fable", envKey: "ANTHROPIC_DEFAULT_FABLE_MODEL" },
  { flag: "opus", envKey: "ANTHROPIC_DEFAULT_OPUS_MODEL" },
  { flag: "sonnet", envKey: "ANTHROPIC_DEFAULT_SONNET_MODEL" },
  { flag: "haiku", envKey: "ANTHROPIC_DEFAULT_HAIKU_MODEL" },
];
const claudePath = () => path.join(home(), ".claude", "settings.json");
const claudeMcpPath = () => path.join(home(), ".claude.json");

const ownedClaudeValues = (settings, server) =>
  claudeOwned.readOwnedClaudeValues(
    {
      settingsFile: claudePath(),
      settings: settings ?? {},
      mcpFile: claudeMcpPath(),
      mcpConfig: readIfParsable(claudeMcpPath()) ?? {},
    },
    { dataDir: currentDataDir(), identity: identityOf(server) },
  );

function clearRegentsClaudeModels(env, ownedSettings) {
  for (const { envKey } of CLAUDE_MODELS) {
    if (claudeOwned.envSlot(envKey) in ownedSettings) delete env[envKey];
  }
}

const claude = {
  id: "claude",
  name: "Claude Code",
  paths: () => [claudePath()],
  async apply({ baseUrl, apiKey, claudeModels }) {
    const file = claudePath();
    const cur = readJson(file) || {};
    const owned = ownedClaudeValues(cur, { baseUrl, apiKey });
    const before = claudeOwned.settingsValues(cur);
    cur.hasCompletedOnboarding = true;
    cur.env = { ...(cur.env || {}), ANTHROPIC_BASE_URL: v1(baseUrl), ANTHROPIC_AUTH_TOKEN: apiKey };
    clearRegentsClaudeModels(cur.env, owned.settings);
    for (const { envKey } of CLAUDE_MODELS) {
      if (claudeModels[envKey]) cur.env[envKey] = claudeModels[envKey];
    }
    const after = claudeOwned.settingsValues(cur);
    writeJson(file, cur, claimWritten({ before, after, owned: owned.settings }));
    if (claudeOwned.EXA_SLOT in owned.mcp) saveOwned(currentDataDir(), claudeMcpPath(), owned.mcp);
    return [file];
  },
  async show() {
    const env = readJson(claudePath())?.env || {};
    const models = {};
    if (isStr(env.ANTHROPIC_MODEL)) models.main = env.ANTHROPIC_MODEL;
    for (const m of CLAUDE_MODELS) if (isStr(env[m.envKey])) models[m.flag] = env[m.envKey];
    return { baseUrl: env.ANTHROPIC_BASE_URL, apiKey: env.ANTHROPIC_AUTH_TOKEN, models };
  },
  async reset(server = {}) {
    const owned = ownedClaudeValues(readIfParsable(claudePath()), server);
    return cleanEach([
      () =>
        editConfig(claudePath(), readJson(claudePath()), (settings) =>
          claudeOwned.disconnectSettings(settings, owned.settings),
        ),
      () =>
        editConfig(claudeMcpPath(), readJson(claudeMcpPath()), (mcpConfig) => {
          if (claudeOwned.EXA_SLOT in owned.mcp) claudeOwned.disconnectExa(mcpConfig);
        }),
    ]);
  },
};

// ── OpenAI Codex CLI ────────────────────────────────────────────────────────
const codexPath = () => path.join(home(), ".codex", "config.toml");
const codexAuthPath = () => path.join(home(), ".codex", "auth.json");

const trackCodex = (cfg) =>
  track(codexPath(), cfg, toolSetups.CODEX_CONFIG.slots, toolSetups.CODEX_CONFIG.connectionIn(cfg));

async function resetCodexConfig() {
  const file = codexPath();
  if (!fs.existsSync(file)) return [];
  const { parseTOML, stringifyTOML } = await toml();
  const config = parseTOML(fs.readFileSync(file, "utf8"));
  const disconnect = () => toolSetups.disconnectCodexConfig(config, trackCodex(config));
  return editConfig(file, config, disconnect, stringifyTOML);
}

function resetCodexAuth(server) {
  const file = codexAuthPath();
  const auth = readJson(file);
  const touched = editConfig(file, auth, () =>
    trackSetup(file, auth, toolSetups.CODEX_AUTH, server).removeOwned(),
  );
  if (touched.length > 0 && Object.keys(auth).length === 0) fs.rmSync(file);
  return touched;
}

// `codex -p <name>` profiles (~/.codex/<name>.config.toml) pointing at the legacy
// provider key would break once its section is dropped — repoint them. Returns files changed.
function migrateCodexProfiles(dir) {
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return []; }
  const legacyLine = new RegExp(`^(\\s*model_provider\\s*=\\s*)(["'])${LEGACY_PROVIDER_KEY}\\2`, "m");
  const changed = [];
  for (const f of files) {
    if (!f.endsWith(".config.toml") || f === "config.toml") continue;
    const file = path.join(dir, f);
    try {
      const text = fs.readFileSync(file, "utf8");
      if (!legacyLine.test(text)) continue;
      writeSecretFile(file, text.replace(legacyLine, `$1"${PROVIDER_KEY}"`));
      changed.push(file);
    } catch { /* unreadable profile — leave it */ }
  }
  return changed;
}

const codex = {
  id: "codex",
  name: "OpenAI Codex CLI",
  paths: () => [codexPath()],
  route: "codex-settings",
  // GET's `current` summary only names the model when the active provider is ours.
  serverModel(data) {
    const m = data?.current?.models?.model;
    return isStr(m) ? m : null;
  },
  async apply({ baseUrl, apiKey, model }) {
    const { parseTOML, stringifyTOML } = await toml();
    const file = codexPath();
    let cfg = {};
    try { cfg = parseTOML(fs.readFileSync(file, "utf8")) || {}; } catch (err) { if (err.code !== "ENOENT") throw err; }
    const tracked = trackCodex(cfg);
    tracked.removeOwned();
    cfg.model = model;
    cfg.model_provider = PROVIDER_KEY;
    cfg.model_providers = cfg.model_providers || {};
    delete cfg.model_providers[LEGACY_PROVIDER_KEY];
    // Custom providers ignore auth.json — key must travel as a static header.
    cfg.model_providers[PROVIDER_KEY] = {
      name: DISPLAY_NAME,
      base_url: v1(baseUrl),
      wire_api: "responses",
      http_headers: { Authorization: `Bearer ${apiKey}` },
    };
    cfg.agents = cfg.agents || {};
    cfg.agents.default_subagent_model = model;
    writeFile(file, stringifyTOML(cfg), tracked.claimWritten());
    return [file, ...migrateCodexProfiles(path.dirname(file))];
  },
  async show() {
    let cfg;
    try {
      const { parseTOML } = await toml();
      cfg = parseTOML(fs.readFileSync(codexPath(), "utf8")) || {};
    } catch (err) {
      if (err.code === "ENOENT") return {};
      throw new Error(`Cannot parse ${codexPath()}: ${err.message}`);
    }
    const p = pickProvider(cfg.model_providers);
    const auth = p?.http_headers?.Authorization;
    return {
      baseUrl: p?.base_url,
      apiKey: isStr(auth) ? auth.replace(/^Bearer\s+/i, "") : undefined,
      models: {
        ...(isStr(cfg.model) ? { main: cfg.model } : {}),
        ...(isStr(cfg.agents?.default_subagent_model) ? { subagent: cfg.agents.default_subagent_model } : {}),
      },
      // Codex only routes through us when this provider is the active one.
      active: PROVIDER_KEYS.includes(cfg.model_provider),
    };
  },
  async reset(server = {}) {
    return cleanEach([resetCodexConfig, () => resetCodexAuth(server)]);
  },
};

// ── OpenCode ────────────────────────────────────────────────────────────────
const opencodePath = () => path.join(home(), ".config", "opencode", "opencode.json");

const opencode = {
  id: "opencode",
  name: "OpenCode",
  paths: () => [opencodePath()],
  route: "opencode-settings",
  serverModel(data) {
    const m = data?.current?.models?.active;
    return isStr(m) ? m : null;
  },
  async apply({ baseUrl, apiKey, model }) {
    const file = opencodePath();
    const cfg = readJson(file) || {};
    cfg.provider = cfg.provider || {};
    // A legacy `9router` entry is carried over to the `regent` key, then removed.
    const p = pickProvider(cfg.provider) || { npm: "@ai-sdk/openai-compatible", options: {}, models: {} };
    p.options = { ...p.options, baseURL: v1(baseUrl), apiKey };
    p.models = p.models || {};
    p.models[model] = { name: model, modalities: { input: ["text", "image"], output: ["text"] } };
    delete cfg.provider[LEGACY_PROVIDER_KEY];
    cfg.provider[PROVIDER_KEY] = p;
    cfg.model = prefixModel(model);
    cfg.agent = cfg.agent || {};
    cfg.agent.explorer = {
      description: "Fast explorer subagent for codebase exploration",
      mode: "subagent",
      model: prefixModel(model),
    };
    writeJson(file, cfg);
    return [file];
  },
  async show() {
    const cfg = readJson(opencodePath()) || {};
    const p = pickProvider(cfg.provider);
    const models = {};
    if (isStr(cfg.model)) models.main = cfg.model;
    if (isStr(cfg.agent?.explorer?.model)) models.explorer = cfg.agent.explorer.model;
    const listed = Object.keys(p?.models || {});
    if (listed.length) models.available = listed.join(", ");
    return { baseUrl: p?.options?.baseURL, apiKey: p?.options?.apiKey, models, active: hasProviderPrefix(cfg.model) };
  },
  async reset() {
    const file = opencodePath();
    return editConfig(file, readJson(file), (cfg) => {
      const isDashboardsEmptyModel = cfg.model === "" && pickProvider(cfg.provider);
      if (hasProviderPrefix(cfg.model) || isDashboardsEmptyModel) delete cfg.model;
      for (const key of PROVIDER_KEYS) removeSlot(cfg, ["provider", key]);
      if (hasProviderPrefix(cfg.agent?.explorer?.model)) removeSlot(cfg, ["agent", "explorer"]);
    });
  },
};

// ── Factory Droid ───────────────────────────────────────────────────────────
const droidPath = () => path.join(home(), ".factory", "settings.json");

const droid = {
  id: "droid",
  name: "Factory Droid",
  paths: () => [droidPath()],
  route: "droid-settings",
  serverModel(data) {
    const m = data?.current?.models?.active;
    return isStr(m) ? m : null;
  },
  async apply({ baseUrl, apiKey, model }) {
    const file = droidPath();
    const cfg = readJson(file) || {};
    cfg.customModels = droidModels.putFirst(cfg.customModels || [], [
      {
        model,
        id: `custom:${PROVIDER_KEY}-0`,
        baseUrl: v1(baseUrl),
        apiKey,
        displayName: model,
        maxOutputTokens: 131072,
        noImageSupport: false,
        provider: "openai",
      },
    ]);
    writeJson(file, cfg);
    return [file];
  },
  async show() {
    const ours = (readJson(droidPath())?.customModels || []).filter(droidModels.isRegentModel);
    return {
      baseUrl: ours[0]?.baseUrl,
      apiKey: ours[0]?.apiKey,
      models: ours.length ? { main: ours[0].model, ...(ours.length > 1 ? { available: ours.map((m) => m.model).join(", ") } : {}) } : {},
    };
  },
  async reset() {
    const file = droidPath();
    return editConfig(file, readJson(file), (cfg) => {
      if (!cfg.customModels?.some(droidModels.isRegentModel)) return;
      const own = droidModels.removeRegentModels(cfg.customModels);
      if (own.length > 0) cfg.customModels = own;
      else delete cfg.customModels;
    });
  },
};

// ── Crush ───────────────────────────────────────────────────────────────────
const crushPath = () => path.join(process.env.XDG_CONFIG_HOME || path.join(home(), ".config"), "crush", "crush.json");

const crush = {
  id: "crush",
  name: "Crush",
  paths: () => [crushPath()],
  route: "crush-settings",
  serverModel(data) {
    const m = data?.current?.models?.model;
    return isStr(m) ? m : null;
  },
  async apply({ baseUrl, apiKey, model }) {
    const file = crushPath();
    const cfg = readJson(file) || {};
    cfg.providers = cfg.providers || {};
    delete cfg.providers[LEGACY_PROVIDER_KEY];
    cfg.providers[PROVIDER_KEY] = {
      type: "openai-compat",
      base_url: v1(baseUrl),
      api_key: apiKey,
      models: [{ id: model, name: model, context_window: 128000 }],
    };
    writeJson(file, cfg);
    return [file];
  },
  async show() {
    const p = pickProvider(readJson(crushPath())?.providers);
    const ids = (p?.models || []).map((m) => m.id).filter(isStr);
    return { baseUrl: p?.base_url, apiKey: p?.api_key, models: ids.length ? { main: ids[0] } : {} };
  },
  async reset() {
    const file = crushPath();
    const cfg = readJson(file);
    if (!pickProvider(cfg?.providers)) return [];
    deleteProviderKeys(cfg.providers);
    if (Object.keys(cfg.providers).length === 0) delete cfg.providers;
    rewriteFile(file, JSON.stringify(cfg, null, 2));
    return [file];
  },
};

const kiloPath = () => path.join(home(), ".local", "share", "kilo", "auth.json");
const vscodeSettingsPath = () => path.join(vscodeUserDir(), "settings.json");

function resetKiloVscode(server) {
  const file = vscodeSettingsPath();
  if (!fs.existsSync(file)) return [];
  const bytes = fs.readFileSync(file);
  const regentsKeys = toolSetups.KILO_VSCODE.slots.map(({ path: [key] }) => key);
  let text;
  let settings;
  try {
    text = decodeVscodeSettings(bytes);
    settings = parseVscodeSettings(text);
  } catch (cause) {
    if (!regentsKeys.some((key) => bytes.includes(key))) return [];
    throw new Error(`Cannot parse ${file}, which may still hold ${DISPLAY_NAME} settings`, { cause });
  }
  const removed = trackSetup(file, settings, toolSetups.KILO_VSCODE, server).removeOwned();
  if (removed.length === 0) return [];
  const set = Object.fromEntries(Object.entries(settings).filter(([key]) => regentsKeys.includes(key)));
  const remove = regentsKeys.filter((key) => !(key in settings));
  rewriteFile(file, editVscodeSettings(text, { set, remove }));
  return [file];
}

const kilo = {
  id: "kilo",
  name: "Kilo Code CLI",
  paths: () => [kiloPath()],
  // No route: the dashboard GET exposes only auth key names, not the model,
  // so kilo falls back to the shared model.
  async apply({ baseUrl, apiKey, model }) {
    const file = kiloPath();
    const auth = readJson(file) || {};
    const tracked = trackSetup(file, auth, toolSetups.KILO_AUTH, { baseUrl, apiKey });
    auth[toolSetups.KILO_ENTRY] = { type: "api-key", apiKey, baseUrl: v1(baseUrl), model };
    writeJson(file, auth, tracked.claimWritten());
    return [file];
  },
  async show() {
    const a = readJson(kiloPath())?.[toolSetups.KILO_ENTRY];
    return { baseUrl: a?.baseUrl, apiKey: a?.apiKey, models: isStr(a?.model) ? { main: a.model } : {} };
  },
  async reset(server = {}) {
    const file = kiloPath();
    return cleanEach([
      () =>
        editConfig(file, readJson(file), (auth) =>
          toolSetups.disconnectKiloAuth(auth, trackSetup(file, auth, toolSetups.KILO_AUTH, server)),
        ),
      () => resetKiloVscode(server),
    ]);
  },
};

// ── Cline CLI ───────────────────────────────────────────────────────────────
const clineDir = () => path.join(home(), ".cline", "data");
const clineState = () => path.join(clineDir(), "globalState.json");
const clineSecrets = () => path.join(clineDir(), "secrets.json");

const recogniseCline = (state, secrets, server) =>
  recogniseSetup(
    {
      address: state?.openAiBaseUrl,
      key: secrets?.openAiApiKey,
      files: [clineState(), clineSecrets()],
    },
    identityOf(server),
  );
const trackClineState = (state, connection) =>
  toolSetups.trackClineState({ dataDir: currentDataDir(), file: clineState(), state, connection });
const trackClineSecrets = (secrets, connection) =>
  track(clineSecrets(), secrets, toolSetups.CLINE_SECRET_SLOTS, connection);

const cline = {
  id: "cline",
  name: "Cline CLI",
  paths: () => [clineState(), clineSecrets()],
  route: "cline-settings",
  serverModel(data) {
    const m = data?.current?.models?.model;
    return isStr(m) ? m : null;
  },
  async apply({ baseUrl, apiKey, model }) {
    const state = readJson(clineState()) || {};
    const secrets = readJson(clineSecrets()) || {};
    const connection = recogniseCline(state, secrets, { baseUrl, apiKey });
    const trackedState = trackClineState(state, connection);
    const trackedSecrets = trackClineSecrets(secrets, connection);
    writeJson(clineState(), state, trackedState.connect({ baseUrl, model }));
    secrets.openAiApiKey = apiKey;
    writeJson(clineSecrets(), secrets, trackedSecrets.claimWritten());
    return [clineState(), clineSecrets()];
  },
  async show() {
    const st = readJson(clineState()) || {};
    const models = {};
    if (isStr(st.openAiModelId)) models.act = st.openAiModelId;
    if (isStr(st.planModeOpenAiModelId)) models.plan = st.planModeOpenAiModelId;
    return {
      baseUrl: st.openAiBaseUrl,
      apiKey: readJson(clineSecrets())?.openAiApiKey,
      models,
      active: st.actModeApiProvider === "openai",
    };
  },
  async reset(server = {}) {
    const connection = recogniseCline(
      readIfParsable(clineState()),
      readIfParsable(clineSecrets()),
      server,
    );
    return cleanEach([
      () =>
        editConfig(clineState(), readJson(clineState()), (state) =>
          trackClineState(state, connection).disconnect(),
        ),
      () =>
        editConfig(clineSecrets(), readJson(clineSecrets()), (secrets) =>
          trackClineSecrets(secrets, connection).removeOwned(),
        ),
    ]);
  },
};

// ── Pi (pi-coding-agent) ────────────────────────────────────────────────────
// Prefers ~/.pi/agent/models.json; an existing legacy ~/.pi/models.json is used instead.
const piPath = () => {
  const agent = path.join(home(), ".pi", "agent", "models.json");
  const root = path.join(home(), ".pi", "models.json");
  return !fs.existsSync(agent) && fs.existsSync(root) ? root : agent;
};

const pi = {
  id: "pi",
  name: "Pi",
  paths: () => [piPath()],
  route: "pi-settings",
  serverModel(data) {
    const id = data?.current?.models?.models?.[0];
    return isStr(id) ? id : null;
  },
  async apply({ baseUrl, apiKey, model }) {
    const file = piPath();
    const cfg = readJson(file) || {};
    cfg.providers = cfg.providers || {};
    const existing = pickProvider(cfg.providers) || {};
    delete cfg.providers[LEGACY_PROVIDER_KEY];
    cfg.providers[PROVIDER_KEY] = {
      ...existing,
      baseUrl: v1(baseUrl),
      apiKey,
      api: "openai-completions",
      models: [{ id: model, name: model, contextWindow: 128000, maxTokens: 16384 }],
    };
    writeJson(file, cfg);
    return [file];
  },
  async show() {
    const p = pickProvider(readJson(piPath())?.providers);
    const ids = (p?.models || []).map((m) => (typeof m === "string" ? m : m?.id)).filter(isStr);
    return {
      baseUrl: p?.baseUrl,
      apiKey: p?.apiKey,
      models: ids.length ? { main: ids[0], ...(ids.length > 1 ? { available: ids.join(", ") } : {}) } : {},
    };
  },
  async reset() {
    const file = piPath();
    const cfg = readJson(file);
    if (!pickProvider(cfg?.providers)) return [];
    deleteProviderKeys(cfg.providers);
    if (Object.keys(cfg.providers).length === 0) delete cfg.providers;
    rewriteFile(file, JSON.stringify(cfg, null, 2));
    return [file];
  },
};

// ── Oh My Pi ────────────────────────────────────────────────────────────────
// Proxy discovery lists every server model under /model, so no model is written.
const ompPath = () => path.join(home(), ".omp", "agent", "models.yml");
const ompDbPath = () => path.join(home(), ".omp", "agent", "agent.db");

async function readYaml(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (err) { if (err.code === "ENOENT") return null; throw err; }
  try {
    const { parseYAML } = await toml();
    return parseYAML(text) || {};
  } catch (err) {
    throw new Error(`Cannot parse ${file}: ${err.message}`);
  }
}

async function resetOmpModels() {
  const { stringifyYAML } = await toml();
  return editConfig(
    ompPath(),
    await readYaml(ompPath()),
    (cfg) => PROVIDER_KEYS.forEach((key) => removeSlot(cfg, ["providers", key])),
    (cfg) => (Object.keys(cfg).length ? stringifyYAML(cfg) : ""),
  );
}

const loadRuntimeSqlite = () => require(path.join(getRuntimeNodeModules(), "better-sqlite3"));

async function resetOmpDb() {
  const isRemoved = await removeRegentCredential(ompDbPath(), loadRuntimeSqlite);
  return isRemoved ? [ompDbPath()] : [];
}

const omp = {
  id: "omp",
  name: "Oh My Pi",
  paths: () => [ompPath()],
  needsModel: false,
  async apply({ baseUrl, apiKey }) {
    const { stringifyYAML } = await toml();
    const file = ompPath();
    const cfg = (await readYaml(file)) || {};
    cfg.providers = cfg.providers || {};
    delete cfg.providers[LEGACY_PROVIDER_KEY];
    cfg.providers[PROVIDER_KEY] = {
      baseUrl: v1(baseUrl),
      apiKey,
      api: "openai-completions",
      authHeader: true,
      disableStrictTools: true,
      discovery: { type: "proxy" },
    };
    writeFile(file, stringifyYAML(cfg));
    return [file];
  },
  async show() {
    const p = pickProvider((await readYaml(ompPath()))?.providers);
    return {
      baseUrl: p?.baseUrl,
      apiKey: p?.apiKey,
      models: p?.discovery?.type === "proxy" ? { main: "(all server models, via discovery)" } : {},
    };
  },
  async reset() {
    return cleanEach([resetOmpModels, resetOmpDb]);
  },
};

const TOOLS = [claude, codex, opencode, droid, crush, kilo, cline, pi, omp];
const TOOL_IDS = TOOLS.map((t) => t.id);
const TOOL_ALIASES = {
  "claude-code": "claude", "claudecode": "claude", "factory": "droid", "kilocode": "kilo",
  "pi-coding-agent": "pi", "oh-my-pi": "omp",
};

function resolveTools(list) {
  const ids = new Set();
  for (const raw of list) {
    const id = String(raw).trim().toLowerCase();
    if (!id) continue;
    if (id === "all") { TOOL_IDS.forEach((t) => ids.add(t)); continue; }
    const real = TOOL_ALIASES[id] || id;
    if (!TOOL_IDS.includes(real)) throw new Error(`Unknown tool "${raw}". Supported: ${TOOL_IDS.join(", ")}, all`);
    ids.add(real);
  }
  return TOOLS.filter((t) => ids.has(t.id));
}

module.exports = { TOOLS, TOOL_IDS, CLAUDE_MODELS, resolveTools, __test__: { stripTrailingCommas } };
