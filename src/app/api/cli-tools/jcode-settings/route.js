"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { jcodeCurrent } from "../currentSummary.js";
import { removeSlot } from "../ownedSlots.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { dotenvString } from "../configText.js";
import { readConfigForStatus, readConfigText, readExistingConfig } from "../existingConfig.js";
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

const withoutRegentTables = (toml) =>
  PROVIDER_KEYS.reduce((text, key) => removeTableTree(text, ["providers", key]), toml);

const parseWithoutRegent = (toml) => {
  const config = parseTOML(toml);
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

const readEnvForStatus = (file) => readConfigText(file).catch(() => null);

const readJcodeFiles = async (readConfig, readEnv) => {
  const [{ content: toml, config }, env, legacyEnv] = await Promise.all([
    readConfig(getConfigPath(), "toml"),
    readEnv(getProviderEnvPath()),
    readEnv(getProviderEnvPath(LEGACY_PROVIDER_KEY)),
  ]);
  return { toml, config, env: env ?? "", legacyEnv: legacyEnv ?? "" };
};

const EARLIER_ENV_HEADER = "# jcode provider environment variables";
const assignmentOf = (name) => `[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*`;
const REGENT_ASSIGNMENT = `${assignmentOf(`(?:${PROVIDER_KEYS.map(envVarName).join("|")})`)}.*`;

const hasKeyIn = (env) => new RegExp(`^${assignmentOf(envVarName())}["']?[^\\s"'#]`, "m").test(env);
const hasRegentLine = (env) => new RegExp(`^${REGENT_ASSIGNMENT}`, "m").test(env);
const withoutRegentLines = (env) =>
  env.replace(new RegExp(`^(?:${EARLIER_ENV_HEADER}|${REGENT_ASSIGNMENT})(?:\\r?\\n|$)`, "gm"), "");

const removeFromConfig = ({ toml, config }) =>
  pickProvider(config.providers) ? [{ file: getConfigPath(), content: disconnectedToml(toml) }] : [];

const removeFromEnv = (key, env) =>
  hasRegentLine(env) ? [{ file: getProviderEnvPath(key), content: withoutRegentLines(env) }] : [];

const planDisconnect = (files) => [
  ...removeFromConfig(files),
  ...removeFromEnv(PROVIDER_KEY, files.env),
  ...removeFromEnv(LEGACY_PROVIDER_KEY, files.legacyEnv),
];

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

    const files = await readJcodeFiles(readConfigForStatus, readEnvForStatus);
    return NextResponse.json({
      installed: true,
      hasRegent: planDisconnect(files).length > 0,
      current: jcodeCurrent(files.config, hasKeyIn(files.env)),
      configPath: getConfigPath(),
    });
  } catch (error) {
    console.error("Error checking jcode settings:", error);
    return NextResponse.json({ error: "Failed to check jcode settings" }, { status: 500 });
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

    const files = await readJcodeFiles(readExistingConfig, readConfigText);
    const content = connectedToml(files.toml, {
      type: "openai-compatible",
      base_url: normalizedBaseUrl,
      auth: "bearer",
      api_key_env: envVarName(),
      env_file: envFileName(),
      default_model: models && models.length > 0 ? models[0] : "cc/claude-opus-4-7",
      requires_api_key: true,
    });

    const ownLines = withoutRegentLines(files.env).replace(/[^\n]$/, "$&\n");
    const keyLine = `${envVarName()}=${dotenvString(apiKey, envVarName())}\n`;
    const envPath = getProviderEnvPath();

    const configDirs = [getJcodeConfigDir(), path.dirname(envPath)];
    await Promise.all(configDirs.map((dir) => fs.mkdir(dir, { recursive: true })));
    await applyChanges([
      { file: getConfigPath(), content },
      { file: envPath, content: `${ownLines}${keyLine}` },
      ...removeFromEnv(LEGACY_PROVIDER_KEY, files.legacyEnv),
    ]);

    return NextResponse.json({
      success: true,
      message: `jcode configured successfully. Use: jcode --provider-profile ${PROVIDER_KEY}`,
      configPath: getConfigPath(),
    });
  } catch (error) {
    console.error("Error configuring jcode:", error);
    return NextResponse.json(
      { error: error.message },
      { status: error.status ?? 500 }
    );
  }
}

export async function DELETE() {
  try {
    await applyChanges(planDisconnect(await readJcodeFiles(readExistingConfig, readConfigText)));

    return NextResponse.json({
      success: true,
      message: `${DISPLAY_NAME} configuration removed from jcode`,
    });
  } catch (error) {
    console.error("Error removing jcode configuration:", error);
    return NextResponse.json(
      { error: error.message },
      { status: error.status ?? 500 }
    );
  }
}
