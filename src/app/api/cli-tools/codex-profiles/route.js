import { NextResponse } from "next/server";
import { configWriter } from "../configFile.js";
import { configErrorStatus } from "../configText.js";
import { buildCodexProfileToml } from "@/app/(dashboard)/dashboard/cli-tools/components/codexConfig.js";
import fs from "fs/promises";
import path from "path";
import os from "os";

const { writeConfigFile, removeConfigFile } = configWriter("codex");

export const dynamic = "force-dynamic";

const getCodexDir = () => path.join(os.homedir(), ".codex");

const isValidProfileName = (name) => {
  return typeof name === "string" && /^[a-zA-Z0-9_-]+$/.test(name) && name.length <= 64 && name.toLowerCase() !== "config";
};

const isValidModel = (model) => {
  return typeof model === "string" && model.trim().length > 0 && model.length <= 256 && !/[\u0000-\u001f\u007f]/.test(model);
};

// GET - List all custom profiles from ~/.codex/*.config.toml
export async function GET() {
  try {
    const codexDir = getCodexDir();
    let files = [];
    try {
      files = await fs.readdir(codexDir);
    } catch (err) {
      if (err.code === "ENOENT") return NextResponse.json({ profiles: [] });
      throw err;
    }

    const profileFiles = files.filter(
      (file) => file.endsWith(".config.toml") && file !== "config.toml"
    );

    const profiles = await Promise.all(
      profileFiles.map(async (file) => {
        const name = file.replace(/\.config\.toml$/, "");
        try {
          const content = await fs.readFile(path.join(codexDir, file), "utf-8");
          const match = content.match(/^\s*model\s*=\s*(["'])([^"\n]+)\1/m);
          return {
            name,
            model: match ? match[2] : "",
            command: `codex -p ${name}`,
          };
        } catch {
          return { name, model: "", command: `codex -p ${name}` };
        }
      })
    );

    profiles.sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ profiles });
  } catch (error) {
    console.error("Error reading codex profiles:", error);
    return NextResponse.json({ error: "Failed to read profiles" }, { status: configErrorStatus(err) });
  }
}

// POST - Create or update a profile ~/.codex/<name>.config.toml
export async function POST(request) {
  try {
    const { name, model } = await request.json();

    const cleanName = typeof name === "string" ? name.trim().toLowerCase() : "";
    if (!isValidProfileName(cleanName)) {
      return NextResponse.json(
        { error: "Profile name can only contain alphanumeric characters, dashes, underscores and cannot be 'config'" },
        { status: 400 }
      );
    }

    const cleanModel = typeof model === "string" ? model.trim() : "";
    if (!isValidModel(cleanModel)) {
      return NextResponse.json({ error: "Invalid model name" }, { status: 400 });
    }

    const codexDir = getCodexDir();
    await fs.mkdir(codexDir, { recursive: true });

    const filePath = path.join(codexDir, `${cleanName}.config.toml`);
    const content = buildCodexProfileToml({ name: cleanName, model: cleanModel });
    await writeConfigFile(filePath, content);

    return NextResponse.json({
      success: true,
      profile: {
        name: cleanName,
        model: cleanModel,
        command: `codex -p ${cleanName}`,
      },
    });
  } catch (error) {
    console.error("Error saving codex profile:", error);
    return NextResponse.json({ error: "Failed to save profile" }, { status: configErrorStatus(error) });
  }
}

// DELETE - Remove a profile ~/.codex/<name>.config.toml
export async function DELETE(request) {
  try {
    const { name } = await request.json();
    const cleanName = typeof name === "string" ? name.trim().toLowerCase() : "";

    if (!isValidProfileName(cleanName)) {
      return NextResponse.json({ error: "Invalid profile name" }, { status: 400 });
    }

    const filePath = path.join(getCodexDir(), `${cleanName}.config.toml`);
    try {
      await fs.access(filePath);
    } catch {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    await removeConfigFile(filePath);

    return NextResponse.json({ success: true, message: `Profile ${cleanName} deleted` });
  } catch (error) {
    console.error("Error deleting codex profile:", error);
    return NextResponse.json({ error: "Failed to delete profile" }, { status: configErrorStatus(err) });
  }
}
