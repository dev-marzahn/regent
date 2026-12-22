"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { kiloCurrent } from "../currentSummary.js";
import { recogniseSetup, trackSlots } from "../ownedSlots.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { DISPLAY_NAME } from "@/shared/constants/brand.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import { parseJSONC } from "confbox";
import toolSetups from "../../../../../cli/src/cli/utils/toolSetups.js";
import vscodePaths from "../../../../../cli/src/cli/utils/vscodePaths.js";
import os from "os";

const { KILO_ENTRY, KILO_VSCODE_ENTRY, KILO_AUTH, KILO_VSCODE, disconnectKiloAuth } = toolSetups;
const { vscodeUserDir } = vscodePaths;
const { writeConfigFile } = configWriter("kilo");

const execAsync = promisify(exec);

const getDataDir = () => path.join(os.homedir(), ".local", "share", "kilo");
const getAuthPath = () => path.join(getDataDir(), "auth.json");
const getVscodeSettingsPath = () => path.join(vscodeUserDir(), "settings.json");

// settings.json is JSONC. Missing → {}; present but unreadable → null, so we never
// replace a file we could not parse with just our two keys.
const readVscodeSettings = async () => {
  let content;
  try {
    content = await fs.readFile(getVscodeSettingsPath(), "utf-8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    return null;
  }
  try {
    const parsed = parseJSONC(content);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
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

const track = async (file, config, { slots, setupIn }, request) => {
  const connection = await recogniseSetup(setupIn(config), request);
  return trackSlots({ file, config, slots, connection });
};
const trackAuth = (auth, request) => track(getAuthPath(), auth, KILO_AUTH, request);
const trackVscode = (vscode, request) => track(getVscodeSettingsPath(), vscode, KILO_VSCODE, request);

const removeFromAuth = async (auth, request) =>
  auth !== null && disconnectKiloAuth(auth, await trackAuth(auth, request));

const removeFromVscode = async (vscode, request) =>
  vscode !== null && (await trackVscode(vscode, request)).removeOwned().length > 0;

const readConnection = async (auth, request) => {
  const authAfter = structuredClone(auth);
  const isInAuth = await removeFromAuth(authAfter, request);
  const isInVscode = await removeFromVscode(await readVscodeSettings(), request);
  const keepsOwnAddress = authAfter?.[KILO_ENTRY]?.baseUrl !== undefined;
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
    const auth = await readJson(getAuthPath());
    return NextResponse.json({
      installed: true,
      settings: { auth: auth ? Object.keys(auth) : [] },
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

    await fs.mkdir(getDataDir(), { recursive: true });

    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;

    const auth = (await readJson(getAuthPath())) || {};
    const trackedAuth = await trackAuth(auth, request);
    auth[KILO_ENTRY] = {
      type: "api-key",
      apiKey,
      baseUrl: normalizedBaseUrl,
      model,
    };
    await writeConfigFile(getAuthPath(), JSON.stringify(auth, null, 2), {
      owned: trackedAuth.claimWritten(),
    });

    // Best-effort: update VS Code extension settings
    try {
      const vscode = await readVscodeSettings();
      if (vscode) {
        const trackedVscode = await trackVscode(vscode, request);
        vscode[KILO_VSCODE_ENTRY] = { name: DISPLAY_NAME, baseURL: normalizedBaseUrl, apiKey };
        vscode["kilocode.defaultModel"] = model;
        await fs.mkdir(vscodeUserDir(), { recursive: true });
        await writeConfigFile(getVscodeSettingsPath(), JSON.stringify(vscode, null, 2), {
          owned: trackedVscode.claimWritten(),
        });
      }
    } catch { /* VS Code settings not writable */ }

    return NextResponse.json({ success: true, message: "Kilo Code settings applied successfully!", authPath: getAuthPath() });
  } catch (error) {
    console.log("Error updating kilo settings:", error);
    return NextResponse.json({ error: "Failed to update kilo settings" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const auth = await readJson(getAuthPath());
    const vscode = await readVscodeSettings();
    if (await removeFromAuth(auth, request)) {
      await writeConfigFile(getAuthPath(), JSON.stringify(auth, null, 2));
    }
    if (await removeFromVscode(vscode, request)) {
      await writeConfigFile(getVscodeSettingsPath(), JSON.stringify(vscode, null, 2));
    }

    return NextResponse.json({ success: true, message: `${DISPLAY_NAME} settings removed from Kilo Code` });
  } catch (error) {
    console.log("Error resetting kilo settings:", error);
    return NextResponse.json({ error: "Failed to reset kilo settings" }, { status: 500 });
  }
}
