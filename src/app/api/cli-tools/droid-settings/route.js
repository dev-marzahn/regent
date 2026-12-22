"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { readConfigForStatus, readExistingConfig } from "../existingConfig.js";
import { droidCurrent } from "../currentSummary.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { DISPLAY_NAME, PROVIDER_KEY } from "@/shared/constants/brand.js";
import droidModels from "../../../../../cli/src/cli/utils/droidModels.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";

const { writeConfigFile } = configWriter("droid");

const execAsync = promisify(exec);

const getDroidDir = () => path.join(os.homedir(), ".factory");
const getDroidSettingsPath = () => path.join(getDroidDir(), "settings.json");

// Check if droid CLI is installed (via which/where or config file exists)
const checkDroidInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where droid" : "which droid";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getDroidSettingsPath());
      return true;
    } catch {
      return false;
    }
  }
};

const regentModelEntries = (models, { baseUrl, apiKey }) =>
  models
    .map((model, i) => ({
      model,
      id: `custom:${PROVIDER_KEY}-${i}`,
      baseUrl: baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`,
      apiKey,
      displayName: model,
      maxOutputTokens: 131072,
      noImageSupport: false,
      provider: "openai",
    }))
    .filter(({ model }) => model && typeof model === "string");

const activeModelFirst = (entries, activeModel) => {
  const active = entries.find((entry) => entry.model === activeModel);
  return active ? [active, ...entries.filter((entry) => entry !== active)] : entries;
};

// Check if settings has our customModels
const hasRegentConfig = (settings) => {
  if (!settings || !settings.customModels) return false;
  return settings.customModels.some(droidModels.isRegentModel);
};

// GET - Check droid CLI and read current settings
export async function GET() {
  try {
    const isInstalled = await checkDroidInstalled();
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Factory Droid CLI is not installed",
      });
    }

    const { config: settings } = await readConfigForStatus(getDroidSettingsPath(), "json");

    return NextResponse.json({
      installed: true,
      hasRegent: hasRegentConfig(settings),
      current: droidCurrent(settings),
      settingsPath: getDroidSettingsPath(),
    });
  } catch (error) {
    console.log("Error checking droid settings:", error);
    return NextResponse.json({ error: "Failed to check droid settings" }, { status: 500 });
  }
}

// POST - Update our customModels (merge with existing settings)
// Accepts either `model` (string, legacy single-model) or `models` (array of strings, multi-model)
// Also accepts `activeModel` to set which model is active/primary
export async function POST(request) {
  try {
    const { baseUrl, apiKey: callerKey, model, models, activeModel } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);
    
    // Accept either `models` (array) or `model` (string, legacy)
    const modelsArray = Array.isArray(models) ? models.slice() : (typeof model === "string" ? [model] : []);
    
    if (!baseUrl || modelsArray.length === 0) {
      return NextResponse.json({ error: "baseUrl and at least one model are required" }, { status: 400 });
    }

    const settingsPath = getDroidSettingsPath();
    const { config: settings } = await readExistingConfig(settingsPath, "json");
    await fs.mkdir(getDroidDir(), { recursive: true });

    const currentModels = settings.customModels ?? [];
    const regentModels = regentModelEntries(modelsArray, { baseUrl, apiKey });
    settings.customModels =
      activeModel === ""
        ? droidModels.putLast(currentModels, regentModels)
        : droidModels.putFirst(currentModels, activeModelFirst(regentModels, activeModel));

    // Write settings
    await writeConfigFile(settingsPath, JSON.stringify(settings, null, 2));

    return NextResponse.json({
      success: true,
      message: "Factory Droid settings applied successfully!",
      settingsPath,
    });
  } catch (error) {
    console.log("Error updating droid settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to update droid settings" }, { status: 500 });
  }
}

// DELETE - Remove our customModels only (keep other settings)
export async function DELETE() {
  try {
    const settingsPath = getDroidSettingsPath();

    const { exists, config: settings } = await readExistingConfig(settingsPath, "json");
    if (!exists) {
      return NextResponse.json({ success: true, message: "No settings file to reset" });
    }

    if (hasRegentConfig(settings)) {
      const userModels = droidModels.removeRegentModels(settings.customModels);
      if (userModels.length > 0) settings.customModels = userModels;
      else delete settings.customModels;
      await writeConfigFile(settingsPath, JSON.stringify(settings, null, 2));
    }

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} settings removed successfully`,
    });
  } catch (error) {
    console.log("Error resetting droid settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to reset droid settings" }, { status: 500 });
  }
}