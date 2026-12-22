import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { codexCurrent } from "../currentSummary.js";
import { recogniseSetup, removeSlot, trackSlots } from "../ownedSlots.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { parseTOML, stringifyTOML } from "confbox";
import { DISPLAY_NAME, PROVIDER_KEY, LEGACY_PROVIDER_KEY, PROVIDER_KEYS } from "@/shared/constants/brand.js";

const { writeConfigFile, removeConfigFile } = configWriter("codex");

export const dynamic = "force-dynamic";

const execAsync = promisify(exec);

const getCodexDir = () => path.join(os.homedir(), ".codex");
const getCodexConfigPath = () => path.join(getCodexDir(), "config.toml");
const getCodexAuthPath = () => path.join(getCodexDir(), "auth.json");

// Flatten confbox-parsed TOML into a writable object, preserving nested tables
const parsedToWritable = (obj) => obj ?? {};

// Set a nested key from a flat dotted path, creating intermediate objects as needed
const setNestedSection = (obj, dottedKey, value) => {
  const keys = dottedKey.split(".");
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (cur[keys[i]] == null || typeof cur[keys[i]] !== "object") {
      cur[keys[i]] = {};
    }
    cur = cur[keys[i]];
  }
  cur[keys[keys.length - 1]] = value;
};

const hasOnlyModel = (role) => Object.keys(role ?? {}).join() === "model";
const CONFIG_SLOTS = [
  { path: ["model"], goesWith: "address" },
  { path: ["agents", "default_subagent_model"], goesWith: "address" },
  { path: ["agents", "subagent"], goesWith: "address", couldBeRegents: hasOnlyModel },
];
const AUTH_SLOTS = [
  { path: ["OPENAI_API_KEY"], goesWith: "key" },
  { path: ["auth_mode"], goesWith: "key", couldBeRegents: (mode) => mode === "apikey" },
];

const trackConfig = (config) =>
  trackSlots({
    file: getCodexConfigPath(),
    config,
    slots: CONFIG_SLOTS,
    connection: { address: PROVIDER_KEYS.includes(config.model_provider) },
  });

const removeLegacyAuthKey = async (request) => {
  const file = getCodexAuthPath();
  let auth;
  try {
    auth = JSON.parse(await fs.readFile(file, "utf-8"));
  } catch {
    return;
  }
  const connection = await recogniseSetup({ key: auth?.OPENAI_API_KEY }, request);
  const removed = trackSlots({ file, config: auth, slots: AUTH_SLOTS, connection }).removeOwned();
  if (removed.length === 0) return;
  if (Object.keys(auth).length === 0) await removeConfigFile(file);
  else await writeConfigFile(file, JSON.stringify(auth, null, 2));
};

// Check if codex CLI is installed (via which/where or config file exists)
const checkCodexInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where codex" : "which codex";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getCodexConfigPath());
      return true;
    } catch {
      return false;
    }
  }
};

// Read current config.toml
const readConfig = async () => {
  try {
    const configPath = getCodexConfigPath();
    const content = await fs.readFile(configPath, "utf-8");
    return content;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

// Check if config has our provider settings (current `regent` key or legacy `9router`)
const hasRegentConfig = (config) => {
  if (!config) return false;
  return PROVIDER_KEYS.some(
    (key) => config.includes(`model_provider = "${key}"`) || config.includes(`[model_providers.${key}]`),
  );
};

// Point `codex -p <name>` profile files (~/.codex/<name>.config.toml) that still use the
// legacy provider key at the current one — the legacy section is dropped on apply.
const migrateLegacyProfiles = async (codexDir) => {
  let files = [];
  try {
    files = await fs.readdir(codexDir);
  } catch { return; }
  const legacyLine = new RegExp(`^(\\s*model_provider\\s*=\\s*)(["'])${LEGACY_PROVIDER_KEY}\\2`, "m");
  await Promise.all(
    files
      .filter((f) => f.endsWith(".config.toml") && f !== "config.toml")
      .map(async (f) => {
        const file = path.join(codexDir, f);
        try {
          const content = await fs.readFile(file, "utf-8");
          if (legacyLine.test(content)) {
            await writeConfigFile(file, content.replace(legacyLine, `$1"${PROVIDER_KEY}"`));
          }
        } catch { /* unreadable profile — leave it */ }
      }),
  );
};

// GET - Check codex CLI and read current settings
export async function GET() {
  try {
    const isInstalled = await checkCodexInstalled();
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "Codex CLI is not installed",
      });
    }

    const config = await readConfig();

    return NextResponse.json({
      installed: true,
      hasRegent: hasRegentConfig(config),
      configPath: getCodexConfigPath(),
      current: codexCurrent(config),
    });
  } catch (error) {
    console.log("Error checking codex settings:", error);
    return NextResponse.json({ error: "Failed to check codex settings" }, { status: 500 });
  }
}

// POST - Update our provider settings (merge with existing config)
export async function POST(request) {
  try {
    const { baseUrl, apiKey: callerKey, model, subagentModel } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);
    
    if (!baseUrl || !model) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    const codexDir = getCodexDir();
    const configPath = getCodexConfigPath();

    // Ensure directory exists
    await fs.mkdir(codexDir, { recursive: true });

    // Read and parse existing config
    let parsed = {};
    try {
      const existingConfig = await fs.readFile(configPath, "utf-8");
      parsed = parsedToWritable(parseTOML(existingConfig));
    } catch { /* No existing config */ }
    const tracked = trackConfig(parsed);
    tracked.removeOwned();

    // Update only our provider fields (api_key goes to auth.json, not config.toml)
    parsed.model = model;
    parsed.model_provider = PROVIDER_KEY;

    // Update or create the provider section; drop the legacy `9router` one so it migrates (no api_key - Codex reads from auth.json)
    // Ensure /v1 suffix is added only once
    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
    // Custom providers ignore auth.json - the key must travel as a static header
    removeSlot(parsed, ["model_providers", LEGACY_PROVIDER_KEY]);
    setNestedSection(parsed, `model_providers.${PROVIDER_KEY}`, {
      name: DISPLAY_NAME,
      base_url: normalizedBaseUrl,
      wire_api: "responses",
      http_headers: { Authorization: `Bearer ${apiKey}` },
    });

    // Subagent model is a scalar under [agents]; agents.<role> now means a custom role
    setNestedSection(parsed, "agents.default_subagent_model", subagentModel || model);

    // Write merged config
    const configContent = stringifyTOML(parsed);
    await writeConfigFile(configPath, configContent, { owned: tracked.claimWritten() });
    await migrateLegacyProfiles(codexDir);

    return NextResponse.json({
      success: true,
      message: "Codex settings applied successfully!",
      configPath,
    });
  } catch (error) {
    console.log("Error updating codex settings:", error);
    return NextResponse.json({ error: "Failed to update codex settings" }, { status: 500 });
  }
}

// DELETE - Remove our provider settings only (keep other settings)
export async function DELETE(request) {
  try {
    const configPath = getCodexConfigPath();
    await removeLegacyAuthKey(request);

    // Read and parse existing config
    let parsed = {};
    try {
      const existingConfig = await fs.readFile(configPath, "utf-8");
      parsed = parsedToWritable(parseTOML(existingConfig));
    } catch (error) {
      if (error.code === "ENOENT") {
        return NextResponse.json({
          success: true,
          message: "No config file to reset",
        });
      }
      throw error;
    }

    const connectedContent = stringifyTOML(parsed);
    trackConfig(parsed).removeOwned();
    if (PROVIDER_KEYS.includes(parsed.model_provider)) delete parsed.model_provider;

    // Remove both the current and the legacy provider sections
    for (const key of PROVIDER_KEYS) removeSlot(parsed, ["model_providers", key]);

    // Write updated config
    const configContent = stringifyTOML(parsed);
    if (configContent !== connectedContent) await writeConfigFile(configPath, configContent);

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} settings removed successfully`,
    });
  } catch (error) {
    console.log("Error resetting codex settings:", error);
    return NextResponse.json({ error: "Failed to reset codex settings" }, { status: 500 });
  }
}
