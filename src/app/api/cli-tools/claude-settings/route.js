"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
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

const readClaudeJson = async () => {
  try {
    const content = await fs.readFile(getClaudeJsonPath(), "utf-8");
    return JSON.parse(content.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
};

const readJsonOrNull = async (filePath) => {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf-8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

const readClaudeFiles = async () => {
  const settingsFile = getClaudeSettingsPath();
  const mcpFile = getClaudeJsonPath();
  const [settings, mcpConfig] = await Promise.all([
    readJsonOrNull(settingsFile),
    readJsonOrNull(mcpFile),
  ]);
  return { settingsFile, settings, mcpFile, mcpConfig: mcpConfig ?? {} };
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

// Read current settings
const readSettings = async () => {
  try {
    const settingsPath = getClaudeSettingsPath();
    const content = await fs.readFile(settingsPath, "utf-8");
    // Tolerate JSONC (trailing commas) and treat unparseable files as "no config"
    // rather than throwing a 500 that the UI misreads as "tool not installed".
    const stripped = content.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(stripped);
  } catch (error) {
    return null;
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

    const settings = await readSettings();
    const hasRegent = await isConnected(settings ?? {}, request);
    const claudeJson = await readClaudeJson();

    return NextResponse.json({
      installed: true,
      hasRegent: hasRegent,
      current: claudeCurrent(settings),
      compactModel: readCompactModel(settings?.env),
      exaMcpEnabled: !!claudeJson?.mcpServers?.exa,
      autoCompactWindow: settings?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW || "",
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
    const { settingsFile, mcpFile, mcpConfig } = files;
    const currentSettings = files.settings ?? {};
    const identity = await readServerIdentity(request);
    const owned = readOwnedClaudeValues({ ...files, settings: currentSettings }, identity);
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
    return NextResponse.json(
      { error: "Failed to update claude settings" },
      { status: 500 }
    );
  }
}


export async function DELETE(request) {
  try {
    const files = await readClaudeFiles();
    const { settingsFile, settings, mcpFile, mcpConfig } = files;
    const identity = await readServerIdentity(request);
    const owned = readOwnedClaudeValues({ ...files, settings: settings ?? {} }, identity);
    if (EXA_SLOT in owned.mcp) await removeExaServer(mcpFile, mcpConfig);

    if (!settings) {
      return NextResponse.json({
        success: true,
        message: "No settings file to reset",
      });
    }

    disconnectSettings(settings, owned.settings);
    await writeConfigFile(settingsFile, JSON.stringify(settings, null, 2));

    return NextResponse.json({
      success: true,
      message: "Settings reset successfully",
    });
  } catch (error) {
    console.log("Error resetting claude settings:", error);
    return NextResponse.json(
      { error: "Failed to reset claude settings" },
      { status: 500 }
    );
  }
}
