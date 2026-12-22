import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import {
  parseConfigText,
  readConfigForStatus,
  readConfigText,
  readExistingConfig,
} from "../existingConfig.js";
import { codexCurrent } from "../currentSummary.js";
import { recogniseSetup, removeSlot, trackSlots } from "../ownedSlots.js";
import toolSetups from "../../../../../cli/src/cli/utils/toolSetups.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { stringifyTOML } from "confbox";
import { DISPLAY_NAME, PROVIDER_KEY, LEGACY_PROVIDER_KEY, PROVIDER_KEYS } from "@/shared/constants/brand.js";

const { CODEX_CONFIG, CODEX_AUTH, disconnectCodexConfig } = toolSetups;
const { writeConfigFile, removeConfigFile } = configWriter("codex");

export const dynamic = "force-dynamic";

const execAsync = promisify(exec);

const getCodexDir = () => path.join(os.homedir(), ".codex");
const getCodexConfigPath = () => path.join(getCodexDir(), "config.toml");
const getCodexAuthPath = () => path.join(getCodexDir(), "auth.json");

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

const trackConfig = (config) =>
  trackSlots({
    file: getCodexConfigPath(),
    config,
    slots: CODEX_CONFIG.slots,
    connection: CODEX_CONFIG.connectionIn(config),
  });

const removeLegacyAuthKey = async (auth, request) => {
  const file = getCodexAuthPath();
  const { slots, setupIn } = CODEX_AUTH;
  const connection = await recogniseSetup(setupIn(auth), request);
  const removed = trackSlots({ file, config: auth, slots, connection }).removeOwned();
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

// Check if config has our provider settings (current `regent` key or legacy `9router`)
const hasRegentConfig = (config) => {
  if (!config) return false;
  return PROVIDER_KEYS.some(
    (key) => config.includes(`model_provider = "${key}"`) || config.includes(`[model_providers.${key}]`),
  );
};

const LEGACY_PROVIDER_LINE = new RegExp(
  `^(\\s*model_provider\\s*=\\s*)(["'])${LEGACY_PROVIDER_KEY}\\2`,
  "m",
);

const readLegacyProfiles = async (codexDir) => {
  const names = await fs.readdir(codexDir).catch(() => []);
  const profiles = names
    .filter((name) => name.endsWith(".config.toml") && name !== "config.toml")
    .map((name) => path.join(codexDir, name));
  const found = await Promise.all(
    profiles.map(async (file) => {
      const content = (await readConfigText(file)) ?? "";
      if (!LEGACY_PROVIDER_LINE.test(content)) return [];
      parseConfigText(file, content, "toml");
      return [{ file, content }];
    }),
  );
  return found.flat();
};

const migrateLegacyProfiles = (profiles) =>
  Promise.allSettled(
    profiles.map(({ file, content }) =>
      writeConfigFile(file, content.replace(LEGACY_PROVIDER_LINE, `$1"${PROVIDER_KEY}"`)),
    ),
  );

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

    const { content } = await readConfigForStatus(getCodexConfigPath(), "toml");

    return NextResponse.json({
      installed: true,
      hasRegent: hasRegentConfig(content),
      configPath: getCodexConfigPath(),
      current: codexCurrent(content),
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

    const { config: parsed } = await readExistingConfig(configPath, "toml");
    const legacyProfiles = await readLegacyProfiles(codexDir);
    await fs.mkdir(codexDir, { recursive: true });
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
    await migrateLegacyProfiles(legacyProfiles);

    return NextResponse.json({
      success: true,
      message: "Codex settings applied successfully!",
      configPath,
    });
  } catch (error) {
    console.log("Error updating codex settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to update codex settings" }, { status: 500 });
  }
}

// DELETE - Remove our provider settings only (keep other settings)
export async function DELETE(request) {
  try {
    const configPath = getCodexConfigPath();
    const [{ config: auth }, { exists, config: parsed }] = await Promise.all([
      readExistingConfig(getCodexAuthPath(), "json"),
      readExistingConfig(configPath, "toml"),
    ]);
    await removeLegacyAuthKey(auth, request);
    if (!exists) {
      return NextResponse.json({ success: true, message: "No config file to reset" });
    }

    const connectedContent = stringifyTOML(parsed);
    disconnectCodexConfig(parsed, trackConfig(parsed));

    // Write updated config
    const configContent = stringifyTOML(parsed);
    if (configContent !== connectedContent) await writeConfigFile(configPath, configContent);

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} settings removed successfully`,
    });
  } catch (error) {
    console.log("Error resetting codex settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to reset codex settings" }, { status: 500 });
  }
}
