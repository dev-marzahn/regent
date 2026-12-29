"use server";

import { NextResponse } from "next/server";
import { BACKUP_SUFFIX, configWriter } from "../configFile.js";
import { coworkCurrent } from "../currentSummary.js";
import { errorResponse } from "../errorResponse.js";
import {
  UnreadableConfigError,
  readConfigForStatus,
  readExistingConfig,
} from "../existingConfig.js";
import { saveOwned } from "../ownedValues.js";
import {
  UnmergeableConfigError,
  disconnectCowork,
  trackCowork,
  trackEntries,
} from "./coworkConfig.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import fs from "fs/promises";
import path from "path";
import os from "os";
import crypto from "crypto";
import { DEFAULT_PLUGINS, LOCAL_STDIO_PLUGINS, buildManagedMcpServers } from "@/shared/constants/coworkPlugins";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { CLI_TOKEN_HEADER, getCliToken } from "@/lib/auth/cliToken";

const { writeConfigFile } = configWriter("cowork");

const APP_PORT = UPDATER_CONFIG.appPort;
const LOCAL_MCP_PREFIX = `http://localhost:${APP_PORT}/api/mcp/`;

// Inject CLI token header into entries pointing at our local /api/mcp/ bridge.
const injectAuthHeaders = async (entries) => {
  const token = await getCliToken();
  for (const e of entries) {
    if (typeof e?.url === "string" && e.url.startsWith(LOCAL_MCP_PREFIX)) {
      e.headers = { ...(e.headers || {}), [CLI_TOKEN_HEADER]: token };
    }
  }
  return entries;
};

// Tools auto-allow per server via toolPolicy["*"] = "allow" semantics.
// 3p schema requires explicit tool names; we mark "*" via operonSkipMcpApprovals instead.

const getCandidateRoots = () => {
  if (os.platform() === "darwin") {
    const base = path.join(os.homedir(), "Library", "Application Support");
    return [path.join(base, "Claude-3p"), path.join(base, "Claude")];
  }
  if (os.platform() === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const roaming = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return [
      path.join(localApp, "Claude-3p"),
      path.join(roaming, "Claude-3p"),
      path.join(localApp, "Claude"),
      path.join(roaming, "Claude"),
    ];
  }
  return [
    path.join(os.homedir(), ".config", "Claude-3p"),
    path.join(os.homedir(), ".config", "Claude"),
  ];
};

const getAppInstallPaths = () => {
  if (os.platform() === "darwin") {
    return ["/Applications/Claude.app", path.join(os.homedir(), "Applications", "Claude.app")];
  }
  if (os.platform() === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    return [
      path.join(localApp, "AnthropicClaude"),
      path.join(programFiles, "Claude"),
      path.join(programFiles, "AnthropicClaude"),
    ];
  }
  return [];
};

const resolveAppRootForRead = async () => {
  const candidates = getCandidateRoots();
  for (const dir of candidates) {
    try {
      await fs.access(path.join(dir, "configLibrary"));
      return dir;
    } catch { /* try next */ }
  }
  return candidates[0];
};

const getWriteRoot = () => getCandidateRoots()[0];
const getConfigDir = async () => path.join(await resolveAppRootForRead(), "configLibrary");
const getWriteConfigDir = () => path.join(getWriteRoot(), "configLibrary");

const get1pRoot = () => {
  if (os.platform() === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Claude");
  if (os.platform() === "win32") {
    const roaming = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(roaming, "Claude");
  }
  return path.join(os.homedir(), ".config", "Claude");
};

const get1pConfigPath = () => path.join(get1pRoot(), "claude_desktop_config.json");

// Build SSE bridge entries pointing at this app's inline /api/mcp/{name} endpoint.
const buildLocalBridgeEntries = (localPluginNames) => {
  const names = Array.isArray(localPluginNames) ? localPluginNames : [];
  const out = [];
  for (const n of names) {
    const def = LOCAL_STDIO_PLUGINS.find((p) => p.name === n);
    if (!def) continue;
    const entry = {
      name: def.name,
      url: `http://localhost:${APP_PORT}/api/mcp/${def.name}/sse`,
      transport: "sse",
    };
    if (Array.isArray(def.toolNames) && def.toolNames.length > 0) {
      const prefix = `${def.name}-`;
      const policy = {};
      for (const t of def.toolNames) {
        policy[t] = "allow";
        policy[`${prefix}${t}`] = "allow";
      }
      entry.toolPolicy = policy;
    }
    out.push(entry);
  }
  return out;
};

// Build entries for user-defined custom MCP plugins (URL or stdio command).
const buildCustomEntries = (customPlugins) => {
  if (!Array.isArray(customPlugins)) return [];
  const out = [];
  for (const p of customPlugins) {
    if (!p?.name || !p?.url) continue;
    out.push({ name: p.name, url: p.url, transport: p.transport || "sse", custom: true });
  }
  return out;
};

const checkInstalled = async () => {
  for (const dir of [...getCandidateRoots(), ...getAppInstallPaths()]) {
    try { await fs.access(dir); return true; } catch { /* try next */ }
  }
  return false;
};

const readJson = async (file, readConfig) => ({
  file,
  config: (await readConfig(file, "json")).config,
});

const readCowork = async (readConfig) => {
  const read = (file) => readJson(file, readConfig);
  const configDir = await getConfigDir();
  const [meta, approvals, desktop] = await Promise.all([
    read(path.join(configDir, "_meta.json")),
    read(path.join(getWriteRoot(), "config.json")),
    read(get1pConfigPath()),
  ]);
  const { appliedId } = meta.config;
  const applied = appliedId ? await read(path.join(configDir, `${appliedId}.json`)) : null;
  return { configDir, meta, applied, approvals, desktop };
};

const listLibraryFiles = async (configDir) => {
  try {
    const found = await fs.readdir(configDir, { withFileTypes: true });
    return found
      .filter((item) => !item.isDirectory() && item.name.endsWith(".json") && item.name !== "_meta.json")
      .map(({ name }) => path.join(configDir, name));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new UnreadableConfigError(configDir);
  }
};

const listLibraryFilesForStatus = async (configDir) => {
  try {
    return await listLibraryFiles(configDir);
  } catch (error) {
    if (error instanceof UnreadableConfigError) return [];
    throw error;
  }
};

const readCoworkLibrary = async (readConfig, listFiles) => {
  const files = await readCowork(readConfig);
  const { configDir, applied } = files;
  const otherFiles = (await listFiles(configDir)).filter((file) => file !== applied?.file);
  const others = await Promise.all(otherFiles.map((file) => readJson(file, readConfig)));
  return { ...files, entries: applied ? [applied, ...others] : others };
};

const inWriteRoot = (name, config) => ({ file: path.join(getWriteConfigDir(), name), config });

const planLibraryWrites = ({ meta, applied }) => {
  if (applied) {
    return { newMeta: null, library: inWriteRoot(path.basename(applied.file), applied.config) };
  }
  const { entries = [] } = meta.config;
  if (!Array.isArray(entries)) throw new UnmergeableConfigError(meta.file, "entries", "a list");
  const id = crypto.randomUUID();
  const config = { ...meta.config, appliedId: id, entries: [...entries, { id, name: "Default" }] };
  return { newMeta: inWriteRoot("_meta.json", config), library: inWriteRoot(`${id}.json`, {}) };
};

const isCopiedToWriteRoot = async (source) => {
  if (source.endsWith(BACKUP_SUFFIX)) return false;
  try {
    await fs.access(source, fs.constants.R_OK);
  } catch {
    throw new UnreadableConfigError(source);
  }
  return true;
};

const copyLibraryToWriteRoot = async (configDir) => {
  const writeDir = getWriteConfigDir();
  if (configDir === writeDir) return;
  const draft = `${writeDir}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.cp(configDir, draft, {
      recursive: true,
      dereference: true,
      filter: isCopiedToWriteRoot,
    });
    await fs.rename(draft, writeDir);
  } finally {
    await fs.rm(draft, { recursive: true, force: true });
  }
};

const writeTracked = async ({ file, config }, claims) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await writeConfigFile(file, JSON.stringify(config, null, 2), claims);
};

export async function GET(request) {
  try {
    const installed = await checkInstalled();
    if (!installed) {
      return NextResponse.json({ installed: false, config: null, message: "Claude Desktop (Cowork mode) not detected" });
    }
    const files = await readCoworkLibrary(readConfigForStatus, listLibraryFilesForStatus);
    const appliedId = files.meta.config.appliedId || null;
    const entries = await trackEntries(files, request);
    const tracked =
      entries.find(({ isConnected }) => isConnected) ??
      entries.find(({ library }) => library === files.applied);
    const configPath = tracked?.library.file ?? null;
    const config = tracked?.library.config;
    const hasRegent = tracked?.isConnected ?? false;

    const baseUrl = config?.inferenceGatewayBaseUrl || null;
    const models = Array.isArray(config?.inferenceModels)
      ? config.inferenceModels.map((m) => (typeof m === "string" ? m : m?.name)).filter(Boolean)
      : [];
    const managedMcp = tracked?.regentServers ?? [];

    // Active local plugins = managedMcp entries whose URL points at our inline bridge.
    const stdioNames = new Set(LOCAL_STDIO_PLUGINS.map((p) => p.name));
    const activeLocalNames = managedMcp
      .filter((m) => stdioNames.has(m.name) && typeof m.url === "string" && m.url.includes("/api/mcp/"))
      .map((m) => m.name);

    // Custom plugins = bridge entries not in preset LOCAL_STDIO_PLUGINS (custom:true or unknown name).
    const activeCustomPlugins = managedMcp
      .filter((m) => m.custom || (!stdioNames.has(m.name) && typeof m.url === "string" && m.url.includes("/api/mcp/")))
      .map((m) => ({ name: m.name, url: m.url, transport: m.transport, custom: true }));

    return NextResponse.json({
      installed: true,
      hasRegent,
      configPath,
      current: hasRegent ? coworkCurrent(config) : null,
      cowork: {
        appliedId,
        baseUrl,
        models,
        provider: config?.inferenceProvider || null,
        plugins: managedMcp.filter((m) => !m.custom && !(stdioNames.has(m.name) && typeof m.url === "string" && m.url.includes("/api/mcp/"))).map((m) => {
          // Strip "{name}-" prefix and dedupe so re-applies don't multiply entries.
          const keys = m.toolPolicy ? Object.keys(m.toolPolicy) : [];
          const prefix = `${m.name}-`;
          const bare = new Set();
          for (const k of keys) {
            let t = k;
            while (t.startsWith(prefix)) t = t.slice(prefix.length);
            bare.add(t);
          }
          // If plugin matches a default, prefer default toolNames (curated/correct).
          const def = DEFAULT_PLUGINS.find((d) => d.name === m.name);
          const toolNames = def && Array.isArray(def.toolNames) ? def.toolNames : Array.from(bare);
          return { name: m.name, url: m.url, transport: m.transport, oauth: !!m.oauth, toolNames };
        }),
        localPlugins: activeLocalNames,
        customPlugins: activeCustomPlugins,
      },
      defaultPlugins: DEFAULT_PLUGINS,
      localStdioPlugins: LOCAL_STDIO_PLUGINS,
    });
  } catch (error) {
    console.log("Error reading cowork settings:", error);
    return NextResponse.json({ error: "Failed to read cowork settings" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey: callerKey, models, plugins, localPlugins, customPlugins } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);

    if (!baseUrl) {
      return NextResponse.json({ error: "baseUrl is required" }, { status: 400 });
    }
    const modelsArray = Array.isArray(models) ? models.filter((m) => typeof m === "string" && m.trim()) : [];
    if (modelsArray.length === 0) {
      return NextResponse.json({ error: "At least one model is required" }, { status: 400 });
    }

    // Respect empty array (user toggled all off); fallback to defaults only when undefined.
    const pluginsArray = Array.isArray(plugins) ? plugins : DEFAULT_PLUGINS;
    const localPluginNames = Array.isArray(localPlugins) ? localPlugins : [];
    // Only URL-based custom plugins allowed (no stdio command spawning).
    const customPluginsArray = (Array.isArray(customPlugins) ? customPlugins : []).filter((p) => p?.url);

    const bridgeEntries = await injectAuthHeaders(buildLocalBridgeEntries(localPluginNames));
    const customEntries = await injectAuthHeaders(buildCustomEntries(customPluginsArray));
    const regentServers = [...buildManagedMcpServers(pluginsArray), ...bridgeEntries, ...customEntries];

    const found = await readCowork(readExistingConfig);
    const { newMeta, library } = planLibraryWrites(found);
    const { approvals, desktop } = found;
    const bootstrapped = desktop.config.deploymentMode !== "3p";
    const tracked = await trackCowork({ library, approvals, desktop }, request, regentServers);
    const claims = tracked.connect({ baseUrl, apiKey, models: modelsArray });

    await copyLibraryToWriteRoot(found.configDir);
    if (newMeta) await writeTracked(newMeta);
    await writeTracked(library, claims.library);
    await writeTracked(approvals, claims.approvals);
    await writeTracked(desktop, claims.desktop);
    const localMcpResult = { applied: localPluginNames, via: "3p-sse-bridge" };

    return NextResponse.json({
      success: true,
      bootstrapped,
      message: bootstrapped
        ? "Cowork enabled (3p mode set). Quit & reopen Claude Desktop."
        : "Cowork settings applied. Quit & reopen Claude Desktop.",
      configPath: library.file,
      skipApprovals: { written: Object.keys(claims.approvals.owned).length },
      localMcp: localMcpResult,
    });
  } catch (error) {
    console.log("Error applying cowork settings:", error);
    return errorResponse(error, "Failed to apply cowork settings");
  }
}

export async function DELETE(request) {
  try {
    const files = await readCoworkLibrary(readExistingConfig, listLibraryFiles);
    if (files.entries.length === 0) {
      return NextResponse.json({ success: true, message: "No active config to reset" });
    }
    const { changedEntries, changedApprovals, changedDesktop } = await disconnectCowork(files, request);
    if (changedDesktop) await writeTracked(files.desktop);
    if (changedApprovals) await writeTracked(files.approvals);
    for (const { library, libraryClaims } of changedEntries) {
      saveOwned(library.file, libraryClaims.owned, libraryClaims.replaced);
    }
    for (const { library } of changedEntries) await writeTracked(library);
    return NextResponse.json({ success: true, message: "Cowork config reset" });
  } catch (error) {
    console.log("Error resetting cowork settings:", error);
    return errorResponse(error, "Failed to reset cowork settings");
  }
}
