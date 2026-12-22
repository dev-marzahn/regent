"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { readConfigForStatus, readExistingConfig } from "../existingConfig.js";
import { openclawCurrent } from "../currentSummary.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import {
  agentDirsOf,
  agentsOf,
  connectSettings,
  disconnectSettings,
  primaryModel,
  providerEntry,
  removeProvider,
} from "./openclawSetup.js";
import { DISPLAY_NAME, PROVIDER_KEY, pickProvider } from "@/shared/constants/brand.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";

const { writeConfigFile, removeConfigFile } = configWriter("openclaw");

const execAsync = promisify(exec);

const getOpenClawDir = () => path.join(os.homedir(), ".openclaw");
const getOpenClawSettingsPath = () => path.join(getOpenClawDir(), "openclaw.json");
const agentFileIn = (agentDir) => path.join(agentDir, "models.json");

// Check if openclaw CLI is installed (via which/where or config file exists)
const checkOpenClawInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where openclaw" : "which openclaw";
    // On Windows, inject %APPDATA%\npm into PATH so npm global packages are found
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getOpenClawSettingsPath());
      return true;
    } catch {
      return false;
    }
  }
};

// Check if settings has our provider (current `regent` or legacy `9router` key)
const hasRegentConfig = (settings) => {
  if (!settings || !settings.models || !settings.models.providers) return false;
  return !!pickProvider(settings.models.providers);
};

// Read per-agent models.json and return current model id (current or legacy provider entry)
const readAgentModel = async (agentDir) => {
  const { config } = await readConfigForStatus(agentFileIn(agentDir), "json");
  return pickProvider(config.providers)?.models?.[0]?.id || null;
};

// GET - Check openclaw CLI and read current settings
export async function GET() {
  try {
    const isInstalled = await checkOpenClawInstalled();
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Open Claw CLI is not installed",
      });
    }

    const { config: settings } = await readConfigForStatus(getOpenClawSettingsPath(), "json");

    // Enrich agents list with current per-agent model from models.json.
    // Coerce agent.model to its string id when OpenClaw stores it as
    // `{ primary, fallbacks }` so downstream `.startsWith()` calls work.
    const enrichedAgents = await Promise.all(
      agentsOf(settings).map(async (agent) => {
        const agentModel = agent.agentDir ? await readAgentModel(agent.agentDir) : null;
        // Only what the dashboard shows: never spread the raw agent entry (it can carry keys).
        return {
          id: agent.id,
          name: typeof agent.name === "string" ? agent.name : null,
          model: primaryModel(agent.model) || null,
          configurable: Boolean(agent.agentDir),
          currentModel: agentModel,
        };
      })
    );

    return NextResponse.json({
      installed: true,
      agents: enrichedAgents,
      hasRegent: hasRegentConfig(settings),
      current: openclawCurrent(settings),
      settingsPath: getOpenClawSettingsPath(),
    });
  } catch (error) {
    console.log("Error checking openclaw settings:", error);
    return NextResponse.json({ error: "Failed to check openclaw settings" }, { status: 500 });
  }
}

const readAgentFile = async (agentDir) => {
  const file = agentFileIn(agentDir);
  const { config } = await readExistingConfig(file, "json");
  return { file, config };
};

const connectAgentFile = async ({ file, config }, endpoint) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  removeProvider(config, ["providers"]);
  config.providers = { ...config.providers, [PROVIDER_KEY]: providerEntry(endpoint) };
  await writeConfigFile(file, JSON.stringify(config, null, 2));
};

const writeRemaining = (file, config) =>
  Object.keys(config).length === 0
    ? removeConfigFile(file)
    : writeConfigFile(file, JSON.stringify(config, null, 2));

const couldHoldAgentFile = async (agentDir) => {
  try {
    return (await fs.stat(agentDir)).isDirectory();
  } catch (error) {
    return !["ENOENT", "ENOTDIR"].includes(error.code);
  }
};

const readAgentFilesToClean = async (settings) => {
  const found = await Promise.all(
    agentDirsOf(settings).map(async (agentDir) =>
      (await couldHoldAgentFile(agentDir)) ? [await readAgentFile(agentDir)] : [],
    ),
  );
  return found.flat();
};

const disconnectAgentFile = async ({ file, config }) => {
  if (!pickProvider(config.providers)) return;
  removeProvider(config, ["providers"]);
  await writeRemaining(file, config);
};

const disconnectAgentFiles = async (agentFiles) => {
  const results = await Promise.allSettled(agentFiles.map(disconnectAgentFile));
  return agentFiles
    .filter((_agentFile, index) => results[index].status === "rejected")
    .map(({ file }) => file);
};

// POST - Update our provider settings (merge with existing settings)
export async function POST(request) {
  try {
    // agentModels: { [agentId]: modelId } for per-agent override
    const { baseUrl, apiKey: callerKey, model, agentModels = {} } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);
    
    if (!baseUrl || !model) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    const settingsPath = getOpenClawSettingsPath();
    const { config: settings } = await readExistingConfig(settingsPath, "json");
    const agents = await Promise.all(
      agentsOf(settings)
        .filter((agent) => agent.agentDir)
        .map(async ({ id, agentDir }) => ({ id, agentFile: await readAgentFile(agentDir) })),
    );
    await fs.mkdir(getOpenClawDir(), { recursive: true });

    const endpoint = { baseUrl: baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`, apiKey };
    const claims = connectSettings(settingsPath, settings, { ...endpoint, model, agentModels });
    await writeConfigFile(settingsPath, JSON.stringify(settings, null, 2), claims);

    const agentWrites = await Promise.allSettled(
      agents.map(({ id, agentFile }) =>
        connectAgentFile(agentFile, { ...endpoint, models: [agentModels[id] || model] }),
      ),
    );
    const failedWrite = agentWrites.find(({ status }) => status === "rejected");
    if (failedWrite) throw failedWrite.reason;

    return NextResponse.json({
      success: true,
      message: "Open Claw settings applied successfully!",
      settingsPath,
    });
  } catch (error) {
    console.log("Error updating openclaw settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to update openclaw settings" }, { status: 500 });
  }
}

// DELETE - Remove our provider settings only (keep other settings)
export async function DELETE() {
  try {
    const settingsPath = getOpenClawSettingsPath();
    const { exists, config: settings } = await readExistingConfig(settingsPath, "json");
    if (!exists) {
      return NextResponse.json({ success: true, message: "No settings file to reset" });
    }

    const uncleanedFiles = await disconnectAgentFiles(await readAgentFilesToClean(settings));
    if (uncleanedFiles.length > 0) {
      const error = `Could not remove ${DISPLAY_NAME} and its API key from ${uncleanedFiles.join(", ")}. Check that the file is valid JSON and can be written, then disconnect again.`;
      return NextResponse.json({ error }, { status: 500 });
    }

    const connected = JSON.stringify(settings);
    disconnectSettings(settingsPath, settings);
    if (JSON.stringify(settings) !== connected) await writeRemaining(settingsPath, settings);

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} settings removed successfully`,
    });
  } catch (error) {
    console.log("Error resetting openclaw settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to reset openclaw settings" }, { status: 500 });
  }
}
