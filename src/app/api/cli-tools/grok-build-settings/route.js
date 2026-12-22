"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { errorResponse } from "../errorResponse.js";
import { grokBuildCurrent } from "../currentSummary.js";
import { readConfigForStatus, readExistingConfig } from "../existingConfig.js";
import { DISPLAY_NAME } from "@/shared/constants/brand.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { parseTOML } from "confbox";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import {
  applyGrokBuildConfig,
  GROK_MAIN_MODEL_SLOT,
  GROK_SUBAGENT_TYPES,
  parseGrokBuildConfig,
  resetGrokBuildConfig,
} from "@/lib/grokBuildConfig";

const { writeConfigFile, removeConfigFile } = configWriter("grok-build");

const execAsync = promisify(exec);

const getGrokDir = () => path.join(os.homedir(), ".grok");
const getGrokConfigPath = () => path.join(getGrokDir(), "config.toml");
const getGrokBinPath = () => path.join(getGrokDir(), "bin", "grok");

const checkGrokInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    await execAsync(isWindows ? "where grok" : "which grok", { windowsHide: true });
    return true;
  } catch {
    for (const candidate of [getGrokBinPath(), getGrokConfigPath()]) {
      try {
        await fs.access(candidate);
        return true;
      } catch { /* try next */ }
    }
    return false;
  }
};

const isValidToml = (text) => {
  try {
    parseTOML(text);
    return true;
  } catch {
    return false;
  }
};

const normalizeContextWindow = (value, model) => {
  const explicit = Number(value);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const slash = model.indexOf("/");
  const provider = slash > 0 ? model.slice(0, slash) : null;
  const modelId = slash > 0 ? model.slice(slash + 1) : model;
  return getCapabilitiesForModel(provider, modelId).contextWindow;
};

const normalizeSubagentModels = (value) => {
  if (value === undefined) return undefined; // backwards-compatible callers leave current overrides untouched
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result = {};
  for (const type of GROK_SUBAGENT_TYPES) {
    const entry = value[type];
    const model = typeof entry === "string" ? entry.trim() : entry?.model?.trim();
    if (!model) continue; // blank means inherit the main model
    result[type] = {
      model,
      contextWindow: normalizeContextWindow(entry?.contextWindow, model),
    };
  }
  return result;
};

export async function GET() {
  try {
    const installed = await checkGrokInstalled();
    if (!installed) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Grok Build is not installed",
      });
    }

    const { content: toml } = await readConfigForStatus(getGrokConfigPath(), "toml");
    return NextResponse.json({
      installed: true,
      hasRegent: resetGrokBuildConfig(toml) !== toml,
      current: grokBuildCurrent(parseGrokBuildConfig(toml)),
      configPath: getGrokConfigPath(),
    });
  } catch (error) {
    console.log("Error checking grok-build settings:", error);
    return NextResponse.json({ error: "Failed to check grok-build settings" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, contextWindow, subagentModels } = await request.json();
    const selectedModel = typeof model === "string" ? model.trim() : "";
    if (!baseUrl || !selectedModel) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    const { content } = await readExistingConfig(getGrokConfigPath(), "toml");
    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
    const toml = applyGrokBuildConfig(content, {
      baseUrl: normalizedBaseUrl,
      apiKey: await resolveCliApiKey(apiKey),
      model: selectedModel,
      contextWindow: normalizeContextWindow(contextWindow, selectedModel),
      subagentModels: normalizeSubagentModels(subagentModels),
    });
    if (!isValidToml(toml)) {
      const error = `${getGrokConfigPath()} sets its models in a way ${DISPLAY_NAME} can't edit, so it was left as it was. Write the default and subagent models as plain one-line strings under [models] and [subagents.models], remove any model.${GROK_MAIN_MODEL_SLOT} or model.${GROK_MAIN_MODEL_SLOT}-<type> set inline or with dotted keys, and try again.`;
      return NextResponse.json({ error }, { status: 409 });
    }
    await fs.mkdir(getGrokDir(), { recursive: true });
    await writeConfigFile(getGrokConfigPath(), toml);

    return NextResponse.json({
      success: true,
      message: "Grok Build settings applied successfully!",
      configPath: getGrokConfigPath(),
      modelSlot: GROK_MAIN_MODEL_SLOT,
    });
  } catch (error) {
    console.log("Error updating grok-build settings:", error);
    return errorResponse(error, "Failed to update grok-build settings");
  }
}

export async function DELETE() {
  try {
    const { content: toml } = await readExistingConfig(getGrokConfigPath(), "toml");
    const next = resetGrokBuildConfig(toml);
    if (next !== toml) {
      if (next.trim()) await writeConfigFile(getGrokConfigPath(), next);
      else await removeConfigFile(getGrokConfigPath());
    }
    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} model slots removed from Grok Build`,
    });
  } catch (error) {
    console.log("Error resetting grok-build settings:", error);
    return errorResponse(error, "Failed to reset grok-build settings");
  }
}
