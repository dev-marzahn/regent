import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import fs from "fs/promises";
import os from "os";
import path from "path";
import {
  IDENTITY_FILES,
  isValidProfileName,
  resolveHermesHome,
  isProfileHome,
  listProfiles,
} from "../../src/app/api/cli-tools/hermes-settings/hermesProfiles.js";

const BASE = "http://127.0.0.1:20128/v1";
const NINE_ROUTER_MODEL = `model:\n  default: "anthropic/claude-sonnet-4-6"\n  provider: "custom"\n  base_url: "${BASE}"\n  api_key: \${OPENAI_API_KEY}\n`;
const ROOT = path.join(os.tmpdir(), "hermes-profiles-props-root");

const validNameArb = fc
  .stringMatching(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
  .filter((name) => name.toLowerCase() !== "default");

const hostileNameArb = fc
  .tuple(
    fc.string({ maxLength: 8 }),
    fc.constantFrom("/", "\\", ".", "..", "../"),
    fc.string({ maxLength: 8 }),
  )
  .map(([head, separator, tail]) => `${head}${separator}${tail}`);

const writeFile = (dir, file, content) => fs.writeFile(path.join(dir, file), content, "utf-8");

let tmpRoot;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-profiles-test-"));
});

afterEach(async () => {
  if (tmpRoot) await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe("hermes profile names", () => {
  it("accepts every inert name and resolves it inside the profiles root", async () => {
    await fc.assert(
      fc.property(validNameArb, (name) => {
        expect(isValidProfileName(name)).toBe(true);
        const home = resolveHermesHome(name, ROOT);
        const profilesRoot = path.resolve(ROOT, "profiles");
        expect(home).toMatchObject({ name, isDefault: false, dir: path.join(profilesRoot, name) });
        expect(home.dir.startsWith(profilesRoot + path.sep)).toBe(true);
        expect(home.configPath).toBe(path.join(home.dir, "config.yaml"));
        expect(home.envPath).toBe(path.join(home.dir, ".env"));
      }),
    );
  });

  it("trims the incoming name", async () => {
    await fc.assert(
      fc.property(validNameArb, fc.constantFrom("", " ", "  ", "\t"), (name, padding) => {
        expect(resolveHermesHome(`${padding}${name}${padding}`, ROOT).name).toBe(name);
      }),
    );
  });

  it("rejects and throws on names carrying separators or dots", async () => {
    await fc.assert(
      fc.property(hostileNameArb, (name) => {
        expect(isValidProfileName(name)).toBe(false);
        expect(() => resolveHermesHome(name, ROOT)).toThrow(/Invalid Hermes profile name/);
      }),
    );
  });

  it("rejects over-long, leading-dash and reserved names", async () => {
    await fc.assert(
      fc.property(validNameArb, fc.integer({ min: 65, max: 90 }), (name, length) => {
        expect(isValidProfileName(name.padEnd(length, "x").slice(0, length))).toBe(false);
        expect(isValidProfileName(`-${name}`)).toBe(false);
      }),
    );
    for (const name of ["default", "Default", "DEFAULT"]) {
      expect(isValidProfileName(name)).toBe(false);
    }
  });

  it.each([[null], [undefined], [42], [{}], [""], ["  "]])(
    "rejects %j as a profile name",
    (name) => {
      expect(isValidProfileName(name)).toBe(false);
    },
  );

  it.each([[null], [undefined], [""], ["  "], ["default"]])(
    "maps %j to the install root",
    (input) => {
      const home = resolveHermesHome(input, tmpRoot);
      expect(home).toMatchObject({ name: "default", dir: tmpRoot, isDefault: true });
      expect(home.configPath).toBe(path.join(tmpRoot, "config.yaml"));
      expect(home.envPath).toBe(path.join(tmpRoot, ".env"));
    },
  );
});

describe("isProfileHome", () => {
  it.each(IDENTITY_FILES)("accepts a directory carrying %s", async (file) => {
    const dir = path.join(tmpRoot, file.replace(/\W/g, "_"));
    await fs.mkdir(dir, { recursive: true });
    await writeFile(dir, file, "");
    expect(await isProfileHome(dir)).toBe(true);
  });

  it("ignores a bare directory (logging/cron leftovers)", async () => {
    const dir = path.join(tmpRoot, "bare");
    await fs.mkdir(dir, { recursive: true });
    await writeFile(dir, "out.log", "noise");
    expect(await isProfileHome(dir)).toBe(false);
  });
});

describe("listProfiles", () => {
  it("returns only the default profile when there is no profiles dir", async () => {
    const profiles = await listProfiles({ root: tmpRoot });
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      name: "default",
      isDefault: true,
      command: "hermes",
      alias: null,
    });
  });

  it("lists recognised profiles and skips bare/invalid directories", async () => {
    await writeFile(tmpRoot, "config.yaml", NINE_ROUTER_MODEL);

    const coder = path.join(tmpRoot, "profiles", "coder");
    await fs.mkdir(coder, { recursive: true });
    await writeFile(
      coder,
      "config.yaml",
      "model:\n  provider: openrouter\n  default: anthropic/claude-opus-4.7\n",
    );
    await writeFile(coder, "profile.yaml", "display_name: Coder Bot\n");

    const research = path.join(tmpRoot, "profiles", "research");
    await fs.mkdir(research, { recursive: true });
    await writeFile(research, "SOUL.md", "You are a researcher.");

    const bare = path.join(tmpRoot, "profiles", "bare");
    await fs.mkdir(bare, { recursive: true });
    await writeFile(bare, "out.log", "noise");

    const invalid = path.join(tmpRoot, "profiles", "Bad.Name");
    await fs.mkdir(invalid, { recursive: true });
    await writeFile(invalid, "config.yaml", NINE_ROUTER_MODEL);

    const profiles = await listProfiles({ root: tmpRoot });
    expect(profiles.map((p) => p.name)).toEqual(["default", "coder", "research"]);

    expect(profiles[0]).toMatchObject({
      isDefault: true,
      hasRegent: true,
      model: "anthropic/claude-sonnet-4-6",
      baseUrl: BASE,
    });
    expect(profiles[1]).toMatchObject({
      name: "coder",
      isDefault: false,
      displayName: "Coder Bot",
      command: "hermes -p coder",
      alias: "coder",
      model: "anthropic/claude-opus-4.7",
      hasRegent: false,
    });
    expect(profiles[2]).toMatchObject({ name: "research", model: null, hasRegent: false });
  });

  it("reports 9router config in a named profile", async () => {
    const coder = path.join(tmpRoot, "profiles", "coder");
    await fs.mkdir(coder, { recursive: true });
    await writeFile(coder, "config.yaml", NINE_ROUTER_MODEL);

    const coderEntry = (await listProfiles({ root: tmpRoot })).find((p) => p.name === "coder");
    expect(coderEntry.hasRegent).toBe(true);
    expect(coderEntry.baseUrl).toBe(BASE);
  });
});
