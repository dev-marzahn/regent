"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { readConfigForStatus, readExistingConfig } from "../existingConfig.js";
import { smeltCurrent } from "../currentSummary.js";
import { trackEndpoint, wouldDisconnectRemove } from "../endpointSlots.js";
import { DISPLAY_NAME, PROVIDER_KEY, PROVIDER_KEYS } from "@/shared/constants/brand.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { exec } from "child_process";
import { promisify } from "util";

const { writeConfigFile, removeConfigFile } = configWriter("smelt");

const execAsync = promisify(exec);

const getSmeltConfigPath = () => path.join(os.homedir(), ".smelt", "config.json");
const getSmeltDir = () => path.dirname(getSmeltConfigPath());

const checkSmeltInstalled = async () => {
  const isWindows = os.platform() === "win32";
  try {
    const command = isWindows ? "where smelt" : "which smelt";
    await execAsync(command, { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(getSmeltConfigPath());
      return true;
    } catch {
      return false;
    }
  }
};

const smeltEndpoint = (config) => ({
  file: getSmeltConfigPath(),
  config,
  paths: { address: ["baseUrl"], key: ["apiKey"], model: ["model"] },
});

const hasManagedMark = (config) => PROVIDER_KEYS.includes(config?._managedBy);
const hasRegentConfig = async (config, request) =>
  hasManagedMark(config) || wouldDisconnectRemove(smeltEndpoint(config), request);

export async function GET(request) {
  try {
    const installed = await checkSmeltInstalled();
    if (!installed) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "Smelt CLI is not installed",
      });
    }

    const { config } = await readConfigForStatus(getSmeltConfigPath(), "json");
    const hasRegent = await hasRegentConfig(config, request);

    return NextResponse.json({
      installed: true,
      hasRegent,
      current: smeltCurrent(config, hasRegent),
      configPath: getSmeltConfigPath(),
    });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
}

export async function POST(request) {
  let rawBody;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: { message: "Invalid JSON body" } }, { status: 400 });
  }

  try {
    const { baseUrl, apiKey, model } = rawBody || {};
    if (!baseUrl) {
      return NextResponse.json({ error: { message: "baseUrl is required" } }, { status: 400 });
    }

    const configPath = getSmeltConfigPath();
    const { config: existing } = await readExistingConfig(configPath, "json");
    await fs.mkdir(getSmeltDir(), { recursive: true });

    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
    const tracked = await trackEndpoint(smeltEndpoint(existing), request);
    Object.assign(existing, {
      baseUrl: normalizedBaseUrl,
      apiKey: await resolveCliApiKey(apiKey),
      model: model || existing.model || "provider/model-id",
      _managedBy: PROVIDER_KEY,
    });

    await writeConfigFile(configPath, JSON.stringify(existing, null, 2), {
      owned: tracked.claimWritten(),
    });

    return NextResponse.json({
      success: true,
      message: "Smelt settings applied successfully!",
      configPath,
    });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: err.status ?? 500 });
  }
}

export async function DELETE(request) {
  try {
    const configPath = getSmeltConfigPath();
    const { exists, config: existing } = await readExistingConfig(configPath, "json");
    if (!exists) {
      return NextResponse.json({ success: true, message: "No config file to reset" });
    }

    const removed = (await trackEndpoint(smeltEndpoint(existing), request)).removeOwned();
    const wasMarked = hasManagedMark(existing);
    if (wasMarked) delete existing._managedBy;

    if (removed.length > 0 || wasMarked) {
      if (Object.keys(existing).length === 0) await removeConfigFile(configPath);
      else await writeConfigFile(configPath, JSON.stringify(existing, null, 2));
    }

    return NextResponse.json({ success: true, message: `Smelt ${DISPLAY_NAME} settings removed` });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: err.status ?? 500 });
  }
}
