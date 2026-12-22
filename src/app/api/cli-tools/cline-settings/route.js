"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { clineCurrent } from "../currentSummary.js";
import { recogniseSetup, trackSlots } from "../ownedSlots.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { getDataDir as getRegentDataDir } from "@/lib/dataDir.js";
import { DISPLAY_NAME, mentionsBrand } from "@/shared/constants/brand.js";
import toolSetups from "../../../../../cli/src/cli/utils/toolSetups.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";

const { CLINE_SECRET_SLOTS, trackClineState } = toolSetups;
const { writeConfigFile } = configWriter("cline");

const execAsync = promisify(exec);

const getDataDir = () => path.join(os.homedir(), ".cline", "data");
const getGlobalStatePath = () => path.join(getDataDir(), "globalState.json");
const getSecretsPath = () => path.join(getDataDir(), "secrets.json");

const checkInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where cline" : "which cline";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getGlobalStatePath());
      return true;
    } catch {
      return false;
    }
  }
};

const readJson = async (filePath) => {
  try {
    const content = await fs.readFile(filePath, "utf-8");
    // Tolerate JSONC (trailing commas) and treat unparseable files as "no config"
    // rather than throwing a 500 that the UI misreads as "tool not installed".
    const stripped = content.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(stripped);
  } catch (error) {
    return null;
  }
};

const readTrackedFiles = async (request) => {
  const stateFile = getGlobalStatePath();
  const secretsFile = getSecretsPath();
  const globalState = (await readJson(stateFile)) || {};
  const secrets = (await readJson(secretsFile)) || {};
  const connection = await recogniseSetup(
    { address: globalState.openAiBaseUrl, key: secrets.openAiApiKey, files: [stateFile, secretsFile] },
    request,
  );
  return {
    globalState,
    secrets,
    trackedState: trackClineState({ dataDir: getRegentDataDir(), file: stateFile, state: globalState, connection }),
    trackedSecrets: trackSlots({ file: secretsFile, config: secrets, slots: CLINE_SECRET_SLOTS, connection }),
  };
};

const hasRegentConfig = (globalState) => {
  if (!globalState) return false;
  const isOpenAi =
    globalState.actModeApiProvider === "openai" || globalState.planModeApiProvider === "openai";
  const baseUrl = globalState.openAiBaseUrl || "";
  return isOpenAi && (baseUrl.includes("localhost") || baseUrl.includes("127.0.0.1") || mentionsBrand(baseUrl));
};

export async function GET() {
  try {
    const installed = await checkInstalled();
    if (!installed) {
      return NextResponse.json({ installed: false, settings: null, message: "Cline CLI is not installed" });
    }
    const globalState = await readJson(getGlobalStatePath());
    return NextResponse.json({
      installed: true,
      settings: {
        actModeApiProvider: globalState?.actModeApiProvider,
        planModeApiProvider: globalState?.planModeApiProvider,
        openAiBaseUrl: globalState?.openAiBaseUrl,
        openAiModelId: globalState?.openAiModelId,
      },
      hasRegent: hasRegentConfig(globalState),
      current: hasRegentConfig(globalState) ? clineCurrent(globalState, await readJson(getSecretsPath())) : null,
      globalStatePath: getGlobalStatePath(),
    });
  } catch (error) {
    console.log("Error checking cline settings:", error);
    return NextResponse.json({ error: "Failed to check cline settings" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey: callerKey, model } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);
    if (!baseUrl || !model) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    await fs.mkdir(getDataDir(), { recursive: true });

    // Cline expects base WITHOUT /v1
    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl.slice(0, -3) : baseUrl;

    const { globalState, secrets, trackedState, trackedSecrets } = await readTrackedFiles(request);
    const owned = trackedState.connect({ baseUrl: normalizedBaseUrl, model });
    await writeConfigFile(getGlobalStatePath(), JSON.stringify(globalState, null, 2), { owned });

    secrets.openAiApiKey = apiKey;
    await writeConfigFile(getSecretsPath(), JSON.stringify(secrets, null, 2), {
      owned: trackedSecrets.claimWritten(),
    });

    return NextResponse.json({ success: true, message: "Cline settings applied successfully!", globalStatePath: getGlobalStatePath() });
  } catch (error) {
    console.log("Error updating cline settings:", error);
    return NextResponse.json({ error: "Failed to update cline settings" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { globalState, secrets, trackedState, trackedSecrets } = await readTrackedFiles(request);

    if (trackedState.disconnect()) {
      await writeConfigFile(getGlobalStatePath(), JSON.stringify(globalState, null, 2));
    }
    if (trackedSecrets.removeOwned().length > 0) {
      await writeConfigFile(getSecretsPath(), JSON.stringify(secrets, null, 2));
    }

    return NextResponse.json({ success: true, message: `${DISPLAY_NAME} settings removed from Cline` });
  } catch (error) {
    console.log("Error resetting cline settings:", error);
    return NextResponse.json({ error: "Failed to reset cline settings" }, { status: 500 });
  }
}
