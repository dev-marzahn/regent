"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { codewhaleCurrent } from "../currentSummary.js";
import {
  disconnectOpenaiTable,
  isOpenaiTableConnected,
  trackOpenaiTable,
} from "../openaiTable.js";
import { DISPLAY_NAME } from "@/shared/constants/brand.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { exec } from "child_process";
import { promisify } from "util";
import { parseTOML, stringifyTOML } from "confbox";

const { writeConfigFile } = configWriter("codewhale");

const execAsync = promisify(exec);

const getCodewhaleDir = () => path.join(os.homedir(), ".codewhale");
const getCodewhaleConfigPath = () => path.join(getCodewhaleDir(), "config.toml");

const checkCodewhaleInstalled = async () => {
  const isWindows = os.platform() === "win32";
  try {
    const command = isWindows ? "where codewhale" : "which codewhale";
    await execAsync(command, { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(getCodewhaleConfigPath());
      return true;
    } catch {
      return false;
    }
  }
};

const readConfig = async () => {
  try {
    return await fs.readFile(getCodewhaleConfigPath(), "utf-8");
  } catch {
    return null;
  }
};

export async function GET(request) {
  try {
    const installed = await checkCodewhaleInstalled();
    if (!installed) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "CodeWhale CLI is not installed",
      });
    }

    const content = await readConfig();
    let config = null;
    try {
      if (content) config = parseTOML(content);
    } catch {}
    const file = getCodewhaleConfigPath();
    const hasRegent = await isOpenaiTableConnected({ file, config, content }, request);

    return NextResponse.json({
      installed: true,
      hasRegent,
      current: codewhaleCurrent(config, hasRegent),
      configPath: file,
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

    const configPath = getCodewhaleConfigPath();
    await fs.mkdir(getCodewhaleDir(), { recursive: true });

    let existing = {};
    try {
      const raw = await fs.readFile(configPath, "utf-8");
      existing = parseTOML(raw);
    } catch {}

    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;

    const tracked = await trackOpenaiTable({ file: configPath, config: existing }, request);
    existing.openai = {
      ...existing.openai,
      base_url: normalizedBaseUrl,
      api_key: await resolveCliApiKey(apiKey),
      model: model || "provider/model-id",
    };

    const header = `# CodeWhale config — managed by ${DISPLAY_NAME}\n\n`;
    const content = header + stringifyTOML(existing);

    await writeConfigFile(configPath, content, { owned: tracked.claimWritten() });

    return NextResponse.json({
      success: true,
      message: "CodeWhale settings applied successfully!",
      configPath,
    });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const configPath = getCodewhaleConfigPath();
    let setup;
    try {
      const raw = await fs.readFile(configPath, "utf-8");
      setup = { file: configPath, config: parseTOML(raw), content: raw };
    } catch {
      return NextResponse.json({ success: true, message: "No config file to reset" });
    }

    await disconnectOpenaiTable("codewhale", setup, request);

    return NextResponse.json({ success: true, message: `${DISPLAY_NAME} removed from CodeWhale` });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
}
