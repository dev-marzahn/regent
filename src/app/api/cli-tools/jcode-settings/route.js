"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { jcodeCurrent } from "../currentSummary.js";
import { removeSlot } from "../ownedSlots.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { dotenvString, configErrorStatus } from "../configText.js";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { exec } from "child_process";
import { isDeepStrictEqual, promisify } from "util";
import { parseTOML, stringifyTOML } from "confbox";
import { removeTableTree, withFinalNewline } from "@/lib/tomlTables.js";
import { DISPLAY_NAME, PROVIDER_KEY, LEGACY_PROVIDER_KEY, PROVIDER_KEYS, pickProvider } from "@/shared/constants/brand.js";

const { writeConfigFile, removeConfigFile } = configWriter("jcode");

const execAsync = promisify(exec);

const getJcodeConfigDir = () => path.join(os.homedir(), ".jcode");
const getConfigPath = () => path.join(getJcodeConfigDir(), "config.toml");

// jcode reads the key from ~/.config/jcode/provider-<key>.env as JCODE_<KEY>_API_KEY.
// Current key: provider-regent.env / JCODE_REGENT_API_KEY; legacy: provider-9router.env.
const envFileName = (key = PROVIDER_KEY) => `provider-${key}.env`;
const envVarName = (key = PROVIDER_KEY) => `JCODE_${key.toUpperCase()}_API_KEY`;

const getProviderEnvPath = (key = PROVIDER_KEY) => {
  const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(configDir, "jcode", envFileName(key));
};

const checkJcodeInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where jcode" : "which jcode";
    await execAsync(command, { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(getJcodeConfigDir());
      return true;
    } catch {
      return false;
    }
  }
};

const readConfigToml = async () => {
  try {
    return await fs.readFile(getConfigPath(), "utf-8");
  } catch {
    return "";
  }
};

const parseConfig = (toml) => {
  try {
    return parseTOML(toml);
  } catch {
    return {};
  }
};

const withoutRegentTables = (toml) =>
  PROVIDER_KEYS.reduce((text, key) => removeTableTree(text, ["providers", key]), toml);

const parseWithoutRegent = (toml) => {
  const config = parseConfig(toml);
  for (const key of PROVIDER_KEYS) removeSlot(config, ["providers", key]);
  return config;
};

const withProviders = (config) => ({ providers: {}, ...config });

const isTextOf = (config, toml) => {
  try {
    return isDeepStrictEqual(withProviders(parseTOML(toml)), withProviders(config));
  } catch {
    return false;
  }
};

const keepTextIfSame = (toml, config) => (isTextOf(config, toml) ? toml : stringifyTOML(config));

const disconnectedToml = (toml) =>
  keepTextIfSame(withoutRegentTables(toml), parseWithoutRegent(toml));

const connectedToml = (toml, provider) => {
  const own = parseWithoutRegent(toml);
  const regent = stringifyTOML({ providers: { [PROVIDER_KEY]: provider } });
  return keepTextIfSame(`${withFinalNewline(withoutRegentTables(toml))}\n${regent}`, {
    ...own,
    providers: { ...own.providers, [PROVIDER_KEY]: provider },
  });
};

const readProviderEnv = async (key) => {
  try {
    return await fs.readFile(getProviderEnvPath(key), "utf-8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
};

const EARLIER_ENV_HEADER = "# jcode provider environment variables";
const assignmentOf = (name) => `[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*`;
const REGENT_ASSIGNMENT = `${assignmentOf(`(?:${PROVIDER_KEYS.map(envVarName).join("|")})`)}.*`;

const hasKeyIn = (env) => new RegExp(`^${assignmentOf(envVarName())}["']?[^\\s"'#]`, "m").test(env);
const hasRegentLine = (env) => new RegExp(`^${REGENT_ASSIGNMENT}`, "m").test(env);
const withoutRegentLines = (env) =>
  env.replace(new RegExp(`^(?:${EARLIER_ENV_HEADER}|${REGENT_ASSIGNMENT})(?:\\r?\\n|$)`, "gm"), "");

const removeFromConfig = async () => {
  const toml = await readConfigToml();
  if (!pickProvider(parseConfig(toml).providers)) return [];
  return [{ file: getConfigPath(), content: disconnectedToml(toml) }];
};

const removeFromEnv = async (key) => {
  const env = await readProviderEnv(key);
  if (!hasRegentLine(env)) return [];
  return [{ file: getProviderEnvPath(key), content: withoutRegentLines(env) }];
};

const planDisconnect = async () =>
  (await Promise.all([removeFromConfig(), ...PROVIDER_KEYS.map(removeFromEnv)])).flat();

const applyChanges = async (changes) => {
  for (const { file, content } of changes) {
    if (content.trim()) await writeConfigFile(file, content);
    else await removeConfigFile(file);
  }
};

export async function GET() {
  try {
    const isInstalled = await checkJcodeInstalled();

    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        message: "jcode not installed. Install via: curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash",
      });
    }

    return NextResponse.json({
      installed: true,
      hasRegent: (await planDisconnect()).length > 0,
      current: jcodeCurrent(parseConfig(await readConfigToml()), hasKeyIn(await readProviderEnv())),
      configPath: getConfigPath(),
    });
  } catch (error) {
    console.error("Error checking jcode settings:", error);
    return NextResponse.json({ error: "Failed to check jcode settings" }, { status: configErrorStatus(error) });
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey: callerKey, models } = await request.json();
    const apiKey = await resolveCliApiKey(callerKey);

    if (!baseUrl) {
      return NextResponse.json(
        { error: "baseUrl is required" },
        { status: 400 }
      );
    }

    const normalizedBaseUrl = baseUrl.endsWith("/v1")
      ? baseUrl
      : `${baseUrl}/v1`;

    const content = connectedToml(await readConfigToml(), {
      type: "openai-compatible",
      base_url: normalizedBaseUrl,
      auth: "bearer",
      api_key_env: envVarName(),
      env_file: envFileName(),
      default_model: models && models.length > 0 ? models[0] : "cc/claude-opus-4-7",
      requires_api_key: true,
    });

    const configDir = getJcodeConfigDir();
    await fs.mkdir(configDir, { recursive: true });

    await writeConfigFile(getConfigPath(), content);

    const xdgConfigDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    const jcodeConfigDir = path.join(xdgConfigDir, "jcode");
    await fs.mkdir(jcodeConfigDir, { recursive: true });

    const ownLines = withoutRegentLines(await readProviderEnv()).replace(/[^\n]$/, "$&\n");
    const keyLine = `${envVarName()}=${dotenvString(apiKey, envVarName())}\n`;
    await writeConfigFile(getProviderEnvPath(), `${ownLines}${keyLine}`);
    await applyChanges(await removeFromEnv(LEGACY_PROVIDER_KEY));

    return NextResponse.json({
      success: true,
      message: `jcode configured successfully. Use: jcode --provider-profile ${PROVIDER_KEY}`,
      configPath: getConfigPath(),
    });
  } catch (error) {
    console.error("Error configuring jcode:", error);
    return NextResponse.json(
      { error: error.message },
      { status: configErrorStatus(error) }
    );
  }
}

export async function DELETE() {
  try {
    await applyChanges(await planDisconnect());

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} configuration removed from jcode`,
    });
  } catch (error) {
    console.error("Error removing jcode configuration:", error);
    return NextResponse.json(
      { error: error.message },
      { status: configErrorStatus(error) }
    );
  }
}
