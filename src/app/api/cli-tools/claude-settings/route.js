"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { readConfigForStatus, readExistingConfig } from "../existingConfig.js";
import { claudeCurrent } from "../currentSummary.js";
import { claimWritten, readServerIdentity } from "../ownedValues.js";
import claudeCompact from "../../../../../cli/src/cli/utils/claudeCompact.js";
import claudeOwned from "../../../../../cli/src/cli/utils/claudeOwned.js";
import { getDataDir } from "@/lib/dataDir.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { isValidClaudeCompactModel } from "@/shared/constants/cliTools";

const { readCompactModel, setCompactModel } = claudeCompact;
const { EXA_SERVER, EXA_SLOT, disconnectExa, disconnectSettings, envSlot, settingsValues } = claudeOwned;
const { writeConfigFile } = configWriter("claude");

const execAsync = promisify(exec);

// Get claude settings path based on OS
const getClaudeSettingsPath = () => {
  const homeDir = os.homedir();
  return path.join(homeDir, ".claude", "settings.json");
};

// Claude Code CLI reads mcpServers from ~/.claude.json (NOT settings.json).
const getClaudeJsonPath = () => path.join(os.homedir(), ".claude.json");

const readClaudeFiles = async () => {
  const settingsFile = getClaudeSettingsPath();
  const mcpFile = getClaudeJsonPath();
  const [settings, mcp] = await Promise.all([
    readExistingConfig(settingsFile, "json"),
    readExistingConfig(mcpFile, "json"),
  ]);
  return {
    settingsFile,
    settings: settings.config,
    settingsExist: settings.exists,
    mcpFile,
    mcpConfig: mcp.config,
  };
};

const readOwnedClaudeValues = (files, identity) =>
  claudeOwned.readOwnedClaudeValues(files, { dataDir: getDataDir(), identity });

const isConnected = async (settings, request) => {
  const identity = await readServerIdentity(request);
  const owned = claudeOwned.readOwnedSettings(getClaudeSettingsPath(), settings, { dataDir: getDataDir(), identity });
  return ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"].some((key) => envSlot(key) in owned);
};

const writeExaServer = async (mcpFile, mcpConfig) => {
  mcpConfig.mcpServers = { ...mcpConfig.mcpServers, exa: EXA_SERVER };
  await writeConfigFile(mcpFile, JSON.stringify(mcpConfig, null, 2), {
    owned: { [EXA_SLOT]: EXA_SERVER },
  });
};

const removeExaServer = async (mcpFile, mcpConfig) => {
  disconnectExa(mcpConfig);
  await writeConfigFile(mcpFile, JSON.stringify(mcpConfig, null, 2));
};

// Check if claude CLI is installed (via which/where or config file exists)
const checkClaudeInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where claude" : "which claude";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getClaudeSettingsPath());
      return true;
    } catch {
      return false;
    }
  }
};

// GET - Check claude CLI and read current settings
export async function GET(request) {
  try {
    const isInstalled = await checkClaudeInstalled();
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Claude CLI is not installed",
      });
    }

    const [{ config: settings }, { config: claudeJson }] = await Promise.all([
      readConfigForStatus(getClaudeSettingsPath(), "json"),
      readConfigForStatus(getClaudeJsonPath(), "json"),
    ]);
    const hasRegent = await isConnected(settings, request);

    return NextResponse.json({
      installed: true,
      hasRegent: hasRegent,
      current: claudeCurrent(settings),
      compactModel: readCompactModel(settings.env),
      exaMcpEnabled: !!claudeJson.mcpServers?.exa,
      autoCompactWindow: settings.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW || "",
      settingsPath: getClaudeSettingsPath(),
    });
  } catch (error) {
    console.log("Error checking claude settings:", error);
    return NextResponse.json(
      { error: "Failed to check claude settings" },
      { status: 500 }
    );
  }
}

// POST - Backup old fields and write new settings
export async function POST(request) {
  try {
    const { env, exaMcpEnabled, autoCompactWindow, compactModel } = await request.json();

    if (!env || typeof env !== "object" || Array.isArray(env)) {
      return NextResponse.json({ error: "Invalid env object" }, { status: 400 });
    }
    if (compactModel !== undefined && compactModel !== "" && !isValidClaudeCompactModel(compactModel)) {
      return NextResponse.json({ error: "Invalid compact model" }, { status: 400 });
    }

    const files = await readClaudeFiles();
    const { settingsFile, settings: currentSettings, mcpFile, mcpConfig } = files;
    const identity = await readServerIdentity(request);
    const owned = readOwnedClaudeValues(files, identity);
    const before = settingsValues(currentSettings);

    // Normalize ANTHROPIC_BASE_URL to ensure /v1 suffix
    if (env.ANTHROPIC_BASE_URL) {
      env.ANTHROPIC_BASE_URL = env.ANTHROPIC_BASE_URL.endsWith("/v1")
        ? env.ANTHROPIC_BASE_URL
        : `${env.ANTHROPIC_BASE_URL}/v1`;
    }

    // Keep an existing real token; only add when absent (or the old placeholder) — Reset clears it.
    const existingToken = currentSettings.env?.ANTHROPIC_AUTH_TOKEN;
    if (existingToken && existingToken !== "sk_9router") {
      delete env.ANTHROPIC_AUTH_TOKEN;
    } else {
      const token = await resolveCliApiKey(env.ANTHROPIC_AUTH_TOKEN);
      if (token) env.ANTHROPIC_AUTH_TOKEN = token;
      else delete env.ANTHROPIC_AUTH_TOKEN;
      if (!token && existingToken) delete currentSettings.env.ANTHROPIC_AUTH_TOKEN;
    }

    // Merge new env with existing settings
    const newSettings = {
      ...currentSettings,
      hasCompletedOnboarding: true,
      env: {
        ...(currentSettings.env || {}),
        ...env,
      },
    };

    // CLAUDE_CODE_AUTO_COMPACT_WINDOW — the token threshold that triggers
    // auto-compact. Only set when a concrete value is chosen; "Default" removes
    // the key so Claude Code derives the window from the model.
    if (autoCompactWindow) {
      newSettings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(autoCompactWindow);
    } else {
      delete newSettings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    }

    const written = claimWritten({
      before,
      after: settingsValues(newSettings),
      owned: owned.settings,
    });
    if (compactModel !== undefined) setCompactModel(newSettings, compactModel.trim());

    const ownsExa = EXA_SLOT in owned.mcp;
    const canWriteExa = ownsExa || !mcpConfig.mcpServers?.exa;
    if (exaMcpEnabled && canWriteExa) await writeExaServer(mcpFile, mcpConfig);
    if (!exaMcpEnabled && ownsExa) await removeExaServer(mcpFile, mcpConfig);

    await fs.mkdir(path.dirname(settingsFile), { recursive: true });
    await writeConfigFile(settingsFile, JSON.stringify(newSettings, null, 2), { owned: written });

    return NextResponse.json({
      success: true,
      message: "Settings updated successfully",
    });
  } catch (error) {
    console.log("Error updating claude settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json(
      { error: "Failed to update claude settings" },
      { status: 500 }
    );
  }
}


export async function DELETE(request) {
  try {
    const files = await readClaudeFiles();
    const { settingsFile, settings, settingsExist, mcpFile, mcpConfig } = files;
    const identity = await readServerIdentity(request);
    const owned = readOwnedClaudeValues(files, identity);
    if (EXA_SLOT in owned.mcp) await removeExaServer(mcpFile, mcpConfig);

    if (!settingsExist) {
      return NextResponse.json({
        success: true,
        message: "No settings file to reset",
      });
    }

    const connected = JSON.stringify(settings, null, 2);
    disconnectSettings(settings, owned.settings);
    const disconnected = JSON.stringify(settings, null, 2);
    if (disconnected !== connected) await writeConfigFile(settingsFile, disconnected);

    return NextResponse.json({
      success: true,
      message: "Settings reset successfully",
    });
  } catch (error) {
    console.log("Error resetting claude settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json(
      { error: "Failed to reset claude settings" },
      { status: 500 }
    );
  }
}
