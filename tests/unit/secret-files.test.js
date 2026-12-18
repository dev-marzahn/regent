import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { jwtVerify } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ensureCliToken } from "../../cli/src/cli/utils/cliToken.js";

const bunMissing = spawnSync("bun", ["--version"]).error?.code === "ENOENT";
let dir;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "secret-files-"));
  vi.resetModules();
  vi.stubEnv("DATA_DIR", dir);
  vi.stubEnv("JWT_SECRET", "");
  vi.stubEnv("CREDENTIALS_KEY", "");
  vi.stubEnv("CREDENTIALS_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it.skipIf(bunMissing || process.platform === "win32")(
  "creates an owner-writable key even under umask 0200",
  async () => {
    await promisify(execFile)(
      "bun",
      [
        "-e",
        `
    import { ensureCredentialsKey } from "./src/lib/credentials/keyring.js";
    process.umask(0o200);
    ensureCredentialsKey();
  `,
      ],
      { env: process.env },
    );
    expect(fs.statSync(path.join(dir, "credentials.key")).mode & 0o777).toBe(0o600);
  },
);

it(
  "two first starts sign and authenticate with the secrets kept on disk",
  { skip: bunMissing },
  async () => {
    const start = async () => {
      const { stdout } = await promisify(execFile)(
        "bun",
        [
          "-e",
          `
      import { createDashboardAuthToken } from "./src/lib/auth/dashboardSession.js";
      import { getConsistentMachineId, getRawMachineId } from "./src/shared/utils/machineId.js";
      import { ensureCredentialsKey } from "./src/lib/credentials/keyring.js";
      console.log(JSON.stringify({
        token: await createDashboardAuthToken(),
        cli: await getConsistentMachineId("9r-cli-auth"),
        raw: await getRawMachineId(),
        keyId: ensureCredentialsKey().currentId,
      }));
    `,
        ],
        { env: process.env },
      );
      return JSON.parse(stdout);
    };
    const starts = await Promise.all([start(), start()]);
    const read = (name) => {
      const file = path.join(dir, name);
      if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      return fs.readFileSync(file, "utf8");
    };
    const jwt = read("jwt-secret");
    const secret = read("auth/cli-secret");
    const raw = read("machine-id");
    const key = read("credentials.key");
    expect(jwt).toMatch(/^[a-f0-9]{64}$/);
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect(key).toMatch(/^[A-Za-z0-9+/]{43}=\n$/);
    const cli = ensureCliToken(dir);
    const { readKeyring } = await import("@/lib/credentials/keyring.js");
    const keyId = readKeyring().currentId;
    for (const result of starts) {
      const { payload } = await jwtVerify(result.token, new TextEncoder().encode(jwt));
      expect(payload.authenticated).toBe(true);
      expect(result.cli).toBe(cli);
      expect(result.raw).toBe(raw);
      expect(result.keyId).toBe(keyId);
    }
  },
);

it("a restart keeps existing sessions and CLI tokens without rewriting files", async () => {
  const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession.js");
  const { getConsistentMachineId } = await import("@/shared/utils/machineId.js");
  const token = await createDashboardAuthToken();
  const cli = await getConsistentMachineId("9r-cli-auth");
  const files = ["jwt-secret", "machine-id", "auth/cli-secret"].map((name) => path.join(dir, name));
  for (const file of files) fs.appendFileSync(file, "\n");
  vi.resetModules();
  const session = await import("@/lib/auth/dashboardSession.js");
  const machine = await import("@/shared/utils/machineId.js");
  expect(await session.verifyDashboardAuthToken(token)).toBe(true);
  expect(await machine.getConsistentMachineId("9r-cli-auth")).toBe(cli);
  for (const file of files) expect(fs.readFileSync(file, "utf8").endsWith("\n")).toBe(true);
});

it("surfaces unreadable secret paths rather than generating replacements", async () => {
  for (const name of ["jwt-secret", "auth/cli-secret", "credentials.key"]) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
  }
  const { ensureCredentialsKey } = await import("@/lib/credentials/keyring.js");
  expect(() => ensureCredentialsKey()).toThrow(/EISDIR/);
  await expect(import("@/lib/auth/dashboardSession.js")).rejects.toMatchObject({ code: "EISDIR" });
  const { getConsistentMachineId } = await import("@/shared/utils/machineId.js");
  await expect(getConsistentMachineId("9r-cli-auth")).rejects.toMatchObject({ code: "EISDIR" });
});
