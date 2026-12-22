// Hermes profile discovery + path resolution.
//
// A Hermes profile is a separate home directory (HERMES_HOME):
//   ~/.hermes                      → the "default" profile (the install root)
//   ~/.hermes/profiles/<name>      → named profile
// Hermes only treats a directory under profiles/ as a profile when it carries one of the
// identity files below; a bare directory left by logging/cron is ignored (docs: Profiles).
// Everything is derived from files on disk — no `hermes` subprocess is spawned, so there is
// no shell interpolation surface at all.
import fs from "fs/promises";
import path from "path";
import os from "os";
import { readServerIdentity } from "../ownedValues.js";
import { readHermesHome, readText } from "./hermesOwned.js";

// Profile names become directory names and command aliases — keep them inert.
export const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const IDENTITY_FILES = ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"];

export const getHermesRoot = (root) => root || path.join(os.homedir(), ".hermes");
export const getProfilesRoot = (root) => path.join(getHermesRoot(root), "profiles");

export const isValidProfileName = (name) =>
  typeof name === "string" && PROFILE_NAME_RE.test(name) && name.toLowerCase() !== "default";

/**
 * Resolve a profile name to its home directory.
 * - empty / "default" → the install root
 * - otherwise → <root>/profiles/<name>, with strict name validation + containment check
 * Throws Error(msg) on an invalid name so the route can answer 400 without touching the fs.
 */
export const resolveHermesHome = (profile, root) => {
  const base = getHermesRoot(root);
  const name = typeof profile === "string" ? profile.trim() : "";
  if (!name || name === "default") {
    return { name: "default", dir: base, configPath: path.join(base, "config.yaml"), envPath: path.join(base, ".env"), isDefault: true };
  }
  if (!isValidProfileName(name)) {
    throw new Error("Invalid Hermes profile name (letters, digits, - and _ only, max 64 chars)");
  }
  const profilesRoot = path.resolve(getProfilesRoot(base));
  const dir = path.resolve(path.join(profilesRoot, name));
  if (dir !== profilesRoot && !dir.startsWith(profilesRoot + path.sep)) {
    throw new Error("Invalid Hermes profile path");
  }
  return { name, dir, configPath: path.join(dir, "config.yaml"), envPath: path.join(dir, ".env"), isDefault: false };
};

export const dirExists = async (dir) => {
  try {
    const st = await fs.stat(dir);
    return st.isDirectory();
  } catch {
    return false;
  }
};

// Recognised as a profile only when one identity file is present (Hermes ignores bare dirs).
export const isProfileHome = async (dir) => {
  for (const file of IDENTITY_FILES) {
    try {
      await fs.stat(path.join(dir, file));
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
};

// `display_name` in profile.yaml — presentation only, the canonical id stays the directory name.
const parseDisplayName = (yaml) => {
  const m = yaml.match(/^display_name:[ \t]*["']?([^"'\r\n]+)["']?/m);
  return m ? m[1].trim() : null;
};

const readProfileState = async (home, identity) => {
  try {
    const { config, hasRegent } = await readHermesHome(home, identity);
    const displayName = parseDisplayName(await readText(path.join(home.dir, "profile.yaml")));
    return { model: config.settings.model, hasRegent, displayName };
  } catch (error) {
    if (!error.code) throw error;
    console.warn(`Could not read the Hermes profile "${home.name}" (${error.code})`);
    return { model: null, hasRegent: false, displayName: null };
  }
};

const buildEntry = async (home, identity) => {
  const { name, dir, isDefault } = home;
  const { model, hasRegent, displayName } = await readProfileState(home, identity);
  return {
    name,
    dir,
    isDefault,
    displayName,
    // What the user types to run this profile (alias is the `~/.local/bin/<name>` wrapper).
    command: isDefault ? "hermes" : `hermes -p ${name}`,
    alias: isDefault ? null : name,
    model: model?.default || null,
    baseUrl: model?.base_url || null,
    hasRegent,
  };
};

const readProfileDirents = async (root) => {
  try {
    return await fs.readdir(getProfilesRoot(root), { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
};

export const listHermesHomes = async (root) => {
  const dirents = await readProfileDirents(root);

  const names = dirents
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((n) => isValidProfileName(n))
    .sort((a, b) => a.localeCompare(b));

  const homes = [resolveHermesHome(null, root)];
  for (const name of names) {
    const home = resolveHermesHome(name, root);
    if (!(await isProfileHome(home.dir))) continue; // bare dir — Hermes ignores it too
    homes.push(home);
  }
  return homes;
};

/**
 * List every Hermes profile on this machine: the default home plus each recognised
 * directory under profiles/. Never throws for a missing install — returns just [default].
 */
export const listProfiles = async ({ root, request } = {}) => {
  const identity = await readServerIdentity(request);
  const homes = await listHermesHomes(root);
  return Promise.all(homes.map((home) => buildEntry(home, identity)));
};
