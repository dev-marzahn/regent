"use server";

import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { hermesCurrent } from "../currentSummary.js";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { DISPLAY_NAME } from "@/shared/constants/brand.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import os from "os";

import {
  upsertModelBlock,
  upsertDelegationBlock,
  upsertAuxRole,
  upsertEnvVar,
  removeEnvVar,
  isCustomBlock,
  upsertSttRegent,
} from "./hermesYaml.js";
import { removeYamlKey } from "./yamlBlocks.js";
import { readServerIdentity } from "../ownedValues.js";
import {
  API_KEY_ENV,
  isSttPath,
  readHermesHome,
  readHermesHomeForStatus,
} from "./hermesOwned.js";
import { resolveHermesHome, listHermesHomes, dirExists } from "./hermesProfiles.js";

const { writeConfigFile } = configWriter("hermes");

const execAsync = promisify(exec);

const getQueryParam = (request, key) => {
  if (!request) return null;
  try {
    const url = request.nextUrl || (typeof request.url === "string" ? new URL(request.url) : null);
    return url?.searchParams?.get(key) || null;
  } catch {
    return null;
  }
};

const getProfileParam = (request) => getQueryParam(request, "profile");

const truthy = (value) => value === true || value === "true" || value === "1";

const resolveHome = (profile) => {
  try {
    return { home: resolveHermesHome(profile) };
  } catch (error) {
    return { error: error.message };
  }
};

const writeConnection = async (home, { config, env }, { yaml, apiKey }) => {
  if (home.isDefault) await fs.mkdir(home.dir, { recursive: true });
  await writeConfigFile(home.configPath, yaml, { owned: config.claimWritten(yaml) });
  if (!apiKey) return;
  const envText = upsertEnvVar(env.text, API_KEY_ENV, apiKey);
  await writeConfigFile(home.envPath, envText, { owned: env.claimWritten(envText) });
};

const checkHermesInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where hermes" : "which hermes";
    await execAsync(command, { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(resolveHermesHome(null).configPath);
      return true;
    } catch {
      return false;
    }
  }
};

const hermesRoleModels = (delegation, auxiliary) => {
  const roles = {};
  if (typeof delegation?.model === "string" && delegation.model) roles.delegation = delegation.model;
  for (const [role, cfg] of Object.entries(auxiliary || {})) {
    if (typeof cfg?.model === "string" && cfg.model) roles[role] = cfg.model;
  }
  return roles;
};

export async function GET(request) {
  try {
    const installed = await checkHermesInstalled();
    if (!installed) {
      return NextResponse.json({ installed: false, settings: null, message: "Hermes Agent is not installed" });
    }

    const { home, error } = resolveHome(getProfileParam(request));
    if (error) return NextResponse.json({ error }, { status: 400 });
    if (!home.isDefault && !(await dirExists(home.dir))) {
      return NextResponse.json({ error: `Hermes profile "${home.name}" not found` }, { status: 404 });
    }

    const identity = await readServerIdentity(request);
    const { config, env, hasRegent } = await readHermesHomeForStatus(home, identity);
    const { model, delegation, auxiliary, stt } = config.settings;
    const hasRegentModel = config.regentPaths.some(([block]) => block === "model");
    const hasRegentStt = config.regentPaths.some(isSttPath);
    return NextResponse.json({
      installed: true,
      profile: { name: home.name, dir: home.dir, isDefault: home.isDefault },
      // Model names per slot only: the parsed blocks can carry a literal api_key.
      roles: hermesRoleModels(delegation, auxiliary),
      stt: { model: hasRegentStt ? stt.openai.model : null },
      hasRegent,
      hasRegentStt,
      current: hasRegentModel ? hermesCurrent(model, env.text) : null,
      configPath: home.configPath,
    });
  } catch (error) {
    console.log("Error checking hermes settings:", error);
    return NextResponse.json({ error: "Failed to check hermes settings" }, { status: 500 });
  }
}

// Endpoint + API key across every profile: refresh the 9router blocks each profile already
// has (models stay per-profile), and wire up profiles that have no main model yet using the
// model chosen in this request. Profiles on another provider are reported, never rewritten.
const applyToAllProfiles = async ({ normalizedBaseUrl, apiKey, model, identity }) => {
  const homes = await listHermesHomes();
  const results = [];
  for (const home of homes) {
    try {
      const tracked = await readHermesHome(home, identity);
      let yaml = tracked.config.text;
      const { model: main, delegation, auxiliary } = tracked.config.settings;

      if (main?.default && isCustomBlock(main)) {
        yaml = upsertModelBlock(yaml, main.default, normalizedBaseUrl);
        if (delegation?.model && isCustomBlock(delegation)) {
          yaml = upsertDelegationBlock(yaml, delegation.model, normalizedBaseUrl);
        }
        for (const [role, cfg] of Object.entries(auxiliary)) {
          if (cfg?.model && isCustomBlock(cfg)) {
            yaml = upsertAuxRole(yaml, role, cfg.model, normalizedBaseUrl);
          }
        }
        await writeConnection(home, tracked, { yaml, apiKey });
        results.push({ profile: home.name, status: "updated", model: main.default });
      } else if (main?.default) {
        results.push({
          profile: home.name,
          status: "skipped",
          reason: `main model uses provider "${main.provider || "unknown"}" — configure this profile individually`,
        });
      } else if (model) {
        yaml = upsertModelBlock(yaml, model, normalizedBaseUrl);
        await writeConnection(home, tracked, { yaml, apiKey });
        results.push({ profile: home.name, status: "updated", model });
      } else {
        results.push({ profile: home.name, status: "skipped", reason: "no main model configured" });
      }
    } catch (error) {
      results.push({ profile: home.name, status: "failed", reason: error.message });
    }
  }
  const updated = results.filter((r) => r.status === "updated").length;
  return NextResponse.json({
    success: updated > 0,
    bulk: true,
    results,
    updated,
    skipped: results.length - updated,
    message: `Updated endpoint on ${updated} profile(s)`,
  });
};

export async function POST(request) {
  try {
    const body = await request.json();
    const { baseUrl, apiKey: callerKey, model, selections, audio } = body;
    const apiKey = await resolveCliApiKey(callerKey);
    // selections: [{role, model}] — "default" plus any auxiliary/delegation slots.
    // Legacy callers (CLI quick setup) send a bare `model` → treat as default role.
    const sel = Array.isArray(selections) && selections.some((s) => s?.role && s?.model)
      ? selections.filter((s) => s?.role && s?.model)
      : model ? [{ role: "default", model }] : [];
    const defaultSel = sel.find((s) => s.role === "default");
    if (!baseUrl || (!defaultSel && !audio)) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    // audio: { enabled, model } — wire Hermes speech-to-text through 9router's
    // /v1/audio/transcriptions. Absent = leave the stt section untouched (legacy CLI
    // callers). enabled:true needs a provider-qualified STT model (9router routes on it);
    // enabled:false removes exactly the wiring this endpoint writes.
    const audioEnabled = audio ? truthy(audio.enabled) : false;
    const audioModel = typeof audio?.model === "string" ? audio.model.trim() : "";
    if (audioEnabled && !audioModel) {
      return NextResponse.json({ error: "audio.model is required when enabling audio transcription" }, { status: 400 });
    }

    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
    const identity = await readServerIdentity(request);

    // applyToAll refreshes endpoint + API key only (and the model blocks those belong to);
    // the stt wiring is per-profile and follows the single-profile path below.
    if (truthy(body.applyToAll ?? getQueryParam(request, "applyToAll"))) {
      return await applyToAllProfiles({ normalizedBaseUrl, apiKey, model: defaultSel?.model, identity });
    }

    // Profile target: JSON body first, then ?profile= — callers reach for either.
    const { home, error } = resolveHome(body.profile ?? getProfileParam(request));
    if (error) return NextResponse.json({ error }, { status: 400 });
    if (!home.isDefault && !(await dirExists(home.dir))) {
      return NextResponse.json({ error: `Hermes profile "${home.name}" not found` }, { status: 404 });
    }

    // Update config.yaml — upsert each role block, keep everything else
    const auxiliaryRoles = sel.map(({ role }) => role).filter((role) => role !== "default" && role !== "delegation");
    const tracked = await readHermesHome(home, identity, auxiliaryRoles);
    let newYaml = tracked.config.text;
    for (const { role, model: roleModel } of sel) {
      if (role === "default") {
        newYaml = upsertModelBlock(newYaml, roleModel, normalizedBaseUrl);
      } else if (role === "delegation") {
        newYaml = upsertDelegationBlock(newYaml, roleModel, normalizedBaseUrl);
      } else {
        newYaml = upsertAuxRole(newYaml, role, roleModel, normalizedBaseUrl);
      }
    }
    if (audioEnabled) {
      newYaml = upsertSttRegent(newYaml, audioModel, normalizedBaseUrl);
    } else if (audio) {
      newYaml = tracked.config.regentPaths.filter(isSttPath).reduce(removeYamlKey, newYaml);
    }
    await writeConnection(home, tracked, { yaml: newYaml, apiKey });

    return NextResponse.json({
      success: true,
      message: home.isDefault ? "Hermes settings applied successfully!" : `Hermes settings applied to profile "${home.name}"!`,
      profile: { name: home.name, dir: home.dir, isDefault: home.isDefault },
      configPath: home.configPath,
    });
  } catch (error) {
    console.log("Error updating hermes settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to update hermes settings" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    let body = null;
    if (request && typeof request.json === "function") {
      try {
        body = await request.json();
      } catch {
        body = null; // CLI reset sends an empty body → default profile
      }
    }

    const { home, error } = resolveHome(body?.profile ?? getProfileParam(request));
    if (error) return NextResponse.json({ error }, { status: 400 });
    if (!home.isDefault && !(await dirExists(home.dir))) {
      return NextResponse.json({ error: `Hermes profile "${home.name}" not found` }, { status: 404 });
    }

    const { config, env } = await readHermesHome(home, await readServerIdentity(request));
    if (config.regentPaths.length > 0) {
      await writeConfigFile(home.configPath, config.regentPaths.reduce(removeYamlKey, config.text));
    }
    if (env.regentPaths.length > 0) {
      await writeConfigFile(home.envPath, removeEnvVar(env.text, API_KEY_ENV));
    }

    const scope = home.isDefault ? "" : ` in profile "${home.name}"`;
    return NextResponse.json({
      success: true,
      profile: home.name,
      message: `${DISPLAY_NAME} settings removed from Hermes${scope}`,
    });
  } catch (error) {
    console.log("Error resetting hermes settings:", error);
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to reset hermes settings" }, { status: 500 });
  }
}
