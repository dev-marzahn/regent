"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { errorResponse } from "../errorResponse.js";
import { readConfigForStatus, readExistingConfig, UnreadableConfigError } from "../existingConfig.js";
import { kiloCurrent } from "../currentSummary.js";
import { recogniseSetup, trackSlots } from "../ownedSlots.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { DISPLAY_NAME } from "@/shared/constants/brand.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import toolSetups from "../../../../../cli/src/cli/utils/toolSetups.js";
import vscodePaths from "../../../../../cli/src/cli/utils/vscodePaths.js";
import vscodeSettings from "../../../../../cli/src/cli/utils/vscodeSettings.js";
import os from "os";

const { KILO_ENTRY, KILO_VSCODE_ENTRY, KILO_AUTH, KILO_VSCODE, disconnectKiloAuth, editKiloVscode } = toolSetups;
const { vscodeUserDir } = vscodePaths;
const { decodeVscodeSettings, parseVscodeSettings } = vscodeSettings;
const { writeConfigFile } = configWriter("kilo");

const execAsync = promisify(exec);

const getDataDir = () => path.join(os.homedir(), ".local", "share", "kilo");
const getAuthPath = () => path.join(getDataDir(), "auth.json");
const getVscodeSettingsPath = () => path.join(vscodeUserDir(), "settings.json");

const emptyVscode = () => ({ text: "", settings: {} });

const readVscode = async () => {
  const file = getVscodeSettingsPath();
  try {
    const text = decodeVscodeSettings(await fs.readFile(file));
    return { text, settings: parseVscodeSettings(text) };
  } catch (error) {
    if (error.code === "ENOENT") return emptyVscode();
    throw new UnreadableConfigError(file);
  }
};

const checkInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where kilo" : "which kilo";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getAuthPath());
      return true;
    } catch {
      return false;
    }
  }
};

const readKiloFiles = async () => {
  const [{ config: auth }, vscode] = await Promise.all([
    readExistingConfig(getAuthPath(), "json"),
    readVscode(),
  ]);
  return { auth, vscode };
};

const track = async (file, config, { slots, setupIn }, request) => {
  const connection = await recogniseSetup(setupIn(config), request);
  return trackSlots({ file, config, slots, connection });
};
const trackAuth = (auth, request) => track(getAuthPath(), auth, KILO_AUTH, request);
const trackVscode = (settings, request) => track(getVscodeSettingsPath(), settings, KILO_VSCODE, request);

const removeFromAuth = async (auth, request) => disconnectKiloAuth(auth, await trackAuth(auth, request));

const removeFromVscode = async (settings, request) =>
  (await trackVscode(settings, request)).removeOwned().length > 0;

const writeVscode = async (text, options) => {
  await fs.mkdir(vscodeUserDir(), { recursive: true });
  await writeConfigFile(getVscodeSettingsPath(), text, options);
};

const readConnection = async (auth, request) => {
  const authAfter = structuredClone(auth);
  const isInAuth = await removeFromAuth(authAfter, request);
  const { settings } = await readVscode().catch(emptyVscode);
  const isInVscode = await removeFromVscode(settings, request);
  const keepsOwnAddress = authAfter[KILO_ENTRY]?.baseUrl !== undefined;
  return {
    hasRegent: isInAuth || isInVscode,
    current: isInAuth && !keepsOwnAddress ? kiloCurrent(auth) : null,
  };
};

export async function GET(request) {
  try {
    const installed = await checkInstalled();
    if (!installed) {
      return NextResponse.json({ installed: false, settings: null, message: "Kilo Code CLI is not installed" });
    }
    const { config: auth } = await readConfigForStatus(getAuthPath(), "json");
    return NextResponse.json({
      installed: true,
      settings: { auth: Object.keys(auth) },
      ...(await readConnection(auth, request)),
      authPath: getAuthPath(),
    });
  } catch (error) {
    console.log("Error checking kilo settings:", error);
    return NextResponse.json({ error: "Failed to check kilo settings" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey: callerKey, model } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);
    if (!baseUrl || !model) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    const { auth, vscode } = await readKiloFiles();
    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;

    const trackedVscode = await trackVscode(vscode.settings, request);
    vscode.settings[KILO_VSCODE_ENTRY] = { name: DISPLAY_NAME, baseURL: normalizedBaseUrl, apiKey };
    vscode.settings["kilocode.defaultModel"] = model;
    const vscodeText = editKiloVscode(vscode.text, vscode.settings);

    const trackedAuth = await trackAuth(auth, request);
    auth[KILO_ENTRY] = {
      type: "api-key",
      apiKey,
      baseUrl: normalizedBaseUrl,
      model,
    };

    await fs.mkdir(getDataDir(), { recursive: true });
    await writeConfigFile(getAuthPath(), JSON.stringify(auth, null, 2), {
      owned: trackedAuth.claimWritten(),
    });
    await writeVscode(vscodeText, { owned: trackedVscode.claimWritten() }).catch((error) =>
      console.warn(`Connected Kilo without VS Code, whose settings can't be written (${error.code})`),
    );

    return NextResponse.json({ success: true, message: "Kilo Code settings applied successfully!", authPath: getAuthPath() });
  } catch (error) {
    console.log("Error updating kilo settings:", error);
    return errorResponse(error, "Failed to update kilo settings");
  }
}

export async function DELETE(request) {
  try {
    const { auth, vscode } = await readKiloFiles();
    const isInAuth = await removeFromAuth(auth, request);
    const isInVscode = await removeFromVscode(vscode.settings, request);
    const vscodeText = editKiloVscode(vscode.text, vscode.settings);

    if (isInAuth) await writeConfigFile(getAuthPath(), JSON.stringify(auth, null, 2));
    if (isInVscode) await writeVscode(vscodeText);

    return NextResponse.json({ success: true, message: `${DISPLAY_NAME} settings removed from Kilo Code` });
  } catch (error) {
    console.log("Error resetting kilo settings:", error);
    return errorResponse(error, "Failed to reset kilo settings");
  }
}
