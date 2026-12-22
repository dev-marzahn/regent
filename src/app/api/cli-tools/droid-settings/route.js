"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { droidCurrent } from "../currentSummary.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { DISPLAY_NAME, LEGACY_DISPLAY_NAME, PROVIDER_KEY } from "@/shared/constants/brand.js";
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

// Read current settings.json
const readSettings = async () => {
  try {
    const settingsPath = getDroidSettingsPath();
    const content = await fs.readFile(settingsPath, "utf-8");
    // Tolerate JSONC (trailing commas) and treat unparseable files as "no config"
    // rather than throwing a 500 that the UI misreads as "tool not installed".
    const stripped = content.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(stripped);
  } catch (error) {
    return null;
  }
};

// Our customModels ids: `custom:regent-<i>` (current) or `custom:9Router-<i>` (legacy)
const MODEL_ID_PREFIXES = [`custom:${PROVIDER_KEY}-`, `custom:${LEGACY_DISPLAY_NAME}`];
const isOurModel = (m) => typeof m?.id === "string" && MODEL_ID_PREFIXES.some((p) => m.id.startsWith(p));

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

const ownModelsInOrder = (settings) =>
  (settings.customModels ?? [])
    .map((model, position) => ({ model, order: model?.index ?? position }))
    .sort((a, b) => a.order - b.order)
    .map(({ model }) => model)
    .filter((model) => !isOurModel(model));

const numbered = (models) => models.map((model, index) => ({ ...model, index }));

// Check if settings has our customModels
const hasRegentConfig = (settings) => {
  if (!settings || !settings.customModels) return false;
  return settings.customModels.some(isOurModel);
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

    const settings = await readSettings();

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

    const droidDir = getDroidDir();
    const settingsPath = getDroidSettingsPath();

    // Ensure directory exists
    await fs.mkdir(droidDir, { recursive: true });

    // Read existing settings or create new
    let settings = {};
    try {
      const existingSettings = await fs.readFile(settingsPath, "utf-8");
      settings = JSON.parse(existingSettings);
    } catch { /* No existing settings */ }

    const userModels = ownModelsInOrder(settings);
    const regentModels = regentModelEntries(modelsArray, { baseUrl, apiKey });
    const orderedModels =
      activeModel === ""
        ? [...userModels, ...regentModels]
        : [...activeModelFirst(regentModels, activeModel), ...userModels];
    settings.customModels = numbered(orderedModels);

    // Write settings
    await writeConfigFile(settingsPath, JSON.stringify(settings, null, 2));

    return NextResponse.json({
      success: true,
      message: "Factory Droid settings applied successfully!",
      settingsPath,
    });
  } catch (error) {
    console.log("Error updating droid settings:", error);
    return NextResponse.json({ error: "Failed to update droid settings" }, { status: 500 });
  }
}

// DELETE - Remove our customModels only (keep other settings)
export async function DELETE() {
  try {
    const settingsPath = getDroidSettingsPath();

    // Read existing settings
    let settings = {};
    try {
      const existingSettings = await fs.readFile(settingsPath, "utf-8");
      settings = JSON.parse(existingSettings);
    } catch (error) {
      if (error.code === "ENOENT") {
        return NextResponse.json({
          success: true,
          message: "No settings file to reset",
        });
      }
      throw error;
    }

    if (hasRegentConfig(settings)) {
      const userModels = ownModelsInOrder(settings);
      if (userModels.length > 0) settings.customModels = numbered(userModels);
      else delete settings.customModels;
      await writeConfigFile(settingsPath, JSON.stringify(settings, null, 2));
    }

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} settings removed successfully`,
    });
  } catch (error) {
    console.log("Error resetting droid settings:", error);
    return NextResponse.json({ error: "Failed to reset droid settings" }, { status: 500 });
  }
}