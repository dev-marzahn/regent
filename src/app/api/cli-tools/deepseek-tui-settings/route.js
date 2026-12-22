"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { deepseekTuiCurrent } from "../currentSummary.js";
import { DISPLAY_NAME } from "@/shared/constants/brand.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { stringifyTOML } from "confbox";
import { trackEndpoint, wouldDisconnectRemove } from "../endpointSlots.js";
import { REGENT_SLOTS, parseExistingToml, parseTomlOrNull, applyRegentConfig } from "./deepseekConfig.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";

const { writeConfigFile } = configWriter("deepseek-tui");

const execAsync = promisify(exec);

const PROVIDER_NAME = DISPLAY_NAME;

const getDeepSeekDir = () => path.join(os.homedir(), ".deepseek");
const getDeepSeekConfigPath = () => path.join(getDeepSeekDir(), "config.toml");

const deepSeekEndpoint = (config) => ({
    file: getDeepSeekConfigPath(),
    config,
    ...REGENT_SLOTS,
});

const checkDeepSeekInstalled = async () => {
    try {
        const isWindows = os.platform() === "win32";
        const command = isWindows ? "where deepseek" : "which deepseek";
        await execAsync(command, { windowsHide: true });
        return true;
    } catch {
        try {
            await fs.access(getDeepSeekConfigPath());
            return true;
        } catch {
            return false;
        }
    }
};

const readConfigToml = async () => {
    try {
        return await fs.readFile(getDeepSeekConfigPath(), "utf-8");
    } catch (error) {
        if (error.code === "ENOENT") return "";
        throw error;
    }
};

export async function GET(request) {
    try {
        const installed = await checkDeepSeekInstalled();
        if (!installed) {
            return NextResponse.json({ installed: false, settings: null, message: "DeepSeek TUI is not installed" });
        }
        const toml = await readConfigToml();
        const hasRegent = await wouldDisconnectRemove(deepSeekEndpoint(parseTomlOrNull(toml)), request);
        return NextResponse.json({
            installed: true,
            hasRegent,
            current: hasRegent ? deepseekTuiCurrent(toml) : null,
            configPath: getDeepSeekConfigPath(),
        });
    } catch (error) {
        console.log("Error checking deepseek-tui settings:", error);
        return NextResponse.json({ error: "Failed to check deepseek-tui settings" }, { status: 500 });
    }
}

export async function POST(request) {
    try {
        const { baseUrl, apiKey, model } = await request.json();
        if (!baseUrl || !model) {
            return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
        }

        const dir = getDeepSeekDir();
        await fs.mkdir(dir, { recursive: true });

        const existing = parseExistingToml(await readConfigToml());
        const tracked = await trackEndpoint(deepSeekEndpoint(existing), request);
        applyRegentConfig(existing, baseUrl, await resolveCliApiKey(apiKey), model);
        await writeConfigFile(getDeepSeekConfigPath(), stringifyTOML(existing), {
            owned: tracked.claimWritten(),
        });

        return NextResponse.json({
            success: true,
            message: "DeepSeek TUI settings applied successfully!",
            configPath: getDeepSeekConfigPath(),
        });
    } catch (error) {
        console.log("Error updating deepseek-tui settings:", error);
        if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
        return NextResponse.json({ error: "Failed to update deepseek-tui settings" }, { status: 500 });
    }
}

export async function DELETE(request) {
    try {
        const configPath = getDeepSeekConfigPath();
        try {
            await fs.access(configPath);
        } catch {
            return NextResponse.json({ success: true, message: "No config file to reset" });
        }

        const existing = parseExistingToml(await readConfigToml());
        const tracked = await trackEndpoint(deepSeekEndpoint(existing), request);
        if (tracked.removeOwned().length > 0) {
            await writeConfigFile(configPath, stringifyTOML(existing));
        }
        return NextResponse.json({ success: true, message: `${PROVIDER_NAME} settings removed from DeepSeek TUI config` });
    } catch (error) {
        console.log("Error resetting deepseek-tui settings:", error);
        if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
        return NextResponse.json({ error: "Failed to reset deepseek-tui settings" }, { status: 500 });
    }
}