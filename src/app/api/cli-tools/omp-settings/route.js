"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { ompCurrent } from "../currentSummary.js";
import { DISPLAY_NAME, PROVIDER_KEY } from "@/shared/constants/brand.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { UnreadableConfigError } from "../existingConfig.js";
import ompAgentDb from "../../../../../cli/src/cli/utils/ompAgentDb.js";
import {
  holdsRegentFields,
  modelsYmlPath,
  readModelsYml,
  removeRegentProvider,
  setRegentProvider,
} from "./ompModelsYml.js";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { exec } from "child_process";
import { promisify } from "util";

const { removeRegentCredential, setRegentCredential } = ompAgentDb;
const { writeConfigFile, removeConfigFile } = configWriter("omp");

const execAsync = promisify(exec);

const getOmpDir = () => path.join(os.homedir(), ".omp", "agent");
const getOmpDbPath = () => path.join(getOmpDir(), "agent.db");

const checkOmpInstalled = async () => {
  const isWindows = os.platform() === "win32";
  try {
    const command = isWindows ? "where omp" : "which omp";
    await execAsync(command, { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(getOmpDbPath());
      return true;
    } catch {
      try {
        await fs.access(modelsYmlPath());
        return true;
      } catch {
        return false;
      }
    }
  }
};

const readModelsYmlForStatus = async () => {
  try {
    return await readModelsYml();
  } catch (error) {
    if (error instanceof UnreadableConfigError) return "";
    throw error;
  }
};

const cleanModelsYml = async () => {
  const current = await readModelsYml();
  const cleaned = removeRegentProvider(current);
  if (cleaned === current) return;
  if (cleaned.trim()) await writeConfigFile(modelsYmlPath(), cleaned);
  else await removeConfigFile(modelsYmlPath());
};

const errorResponse = (...errors) =>
  NextResponse.json(
    { error: { message: errors.map((error) => error.message).join(". ") } },
    { status: Math.max(...errors.map((error) => error.status ?? 500)) },
  );

export async function GET() {
  try {
    const installed = await checkOmpInstalled();
    if (!installed) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "Oh My Pi is not installed",
      });
    }

    const content = await readModelsYmlForStatus();
    const hasRegent = holdsRegentFields(content);

    return NextResponse.json({
      installed: true,
      hasRegent,
      current: hasRegent ? ompCurrent(content) : null,
      configPath: modelsYmlPath(),
    });
  } catch (err) {
    return errorResponse(err);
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
    const { baseUrl, apiKey } = rawBody || {};
    if (!baseUrl) {
      return NextResponse.json({ error: { message: "baseUrl is required" } }, { status: 400 });
    }

    const resolvedKey = await resolveCliApiKey(apiKey);

    const updated = setRegentProvider(await readModelsYml(), {
      baseUrl: baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`,
      apiKey: resolvedKey,
    });
    await fs.mkdir(getOmpDir(), { recursive: true });
    await writeConfigFile(modelsYmlPath(), updated);
    await setRegentCredential(getOmpDbPath(), { apiKey: resolvedKey, baseUrl });

    return NextResponse.json({
      success: true,
      message: `Oh My Pi settings applied! Run 'omp' and all ${DISPLAY_NAME} models appear under ${PROVIDER_KEY} in /model.`,
      configPath: modelsYmlPath(),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE() {
  const [modelsYml] = await Promise.allSettled([cleanModelsYml()]);
  if (modelsYml.reason instanceof UnreadableConfigError) return errorResponse(modelsYml.reason);
  const [agentDb] = await Promise.allSettled([removeRegentCredential(getOmpDbPath())]);
  const failures = [modelsYml, agentDb].flatMap(({ reason }) => reason ?? []);
  if (failures.length) return errorResponse(...failures);

  return NextResponse.json({
    success: true,
    message: `${DISPLAY_NAME} removed from Oh My Pi`,
  });
}
