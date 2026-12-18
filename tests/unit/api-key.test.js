import { randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { generateApiKeyWithMachine } from "@/shared/utils/apiKey.js";
import { loadOrCreateSecretFile } from "@/lib/secretFile.js";

vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal();
  return { ...crypto, randomInt: vi.fn(crypto.randomInt), randomBytes: vi.fn(crypto.randomBytes) };
});

const machineId = "abcdef0123456789";
let tempDir;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "key-test-"));
  vi.stubEnv("DATA_DIR", tempDir);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

it("generates distinct keys without reading environment secrets or creating files", () => {
  const env = process.env;
  const reads = new Set();
  process.env = new Proxy(env, {
    get(target, name) {
      reads.add(name);
      return target[name];
    },
  });
  let first, second;
  try {
    first = generateApiKeyWithMachine(machineId);
    second = generateApiKeyWithMachine(machineId);
  } finally {
    process.env = env;
  }
  expect([...reads].filter((name) => /SECRET/.test(name))).toEqual([]);
  expect(fs.readdirSync(tempDir)).toEqual([]);
  expect(first.key).toMatch(/^sk-abcdef0123456789-[a-z0-9]{24}-[0-9a-f]{8}$/);
  expect(second.keyId).not.toBe(first.keyId);
  expect(second.key).not.toBe(first.key);
});

it("uses fresh cryptographic draws for every ID character and each four-byte tail", () => {
  randomInt.mockClear();
  randomBytes.mockClear();
  for (let i = 0; i < 48; i++) randomInt.mockReturnValueOnce(i % 36);
  randomBytes.mockReturnValueOnce(Buffer.from("0012abcd", "hex"));
  randomBytes.mockReturnValueOnce(Buffer.from("fedcba98", "hex"));

  const first = generateApiKeyWithMachine(machineId);
  const second = generateApiKeyWithMachine(machineId);

  expect(randomInt.mock.calls).toEqual(Array(48).fill([36]));
  expect(randomBytes.mock.calls).toEqual([[4], [4]]);
  expect(first.key).toBe(`sk-${machineId}-abcdefghijklmnopqrstuvwx-0012abcd`);
  expect(second.key).toBe(`sk-${machineId}-yz0123456789abcdefghijkl-fedcba98`);
});

it("authenticates stored and newly issued keys before validating chat input, but rejects altered keys", async () => {
  const { createApiKey, updateApiKey } = await import("@/lib/db/index.js");
  const { POST } = await import("@/app/api/v1/chat/completions/route.js");
  const existing = await createApiKey("existing", machineId);
  const oldKey = "sk-abcdef0123456789-abcdefghijklmnopqrstuvwx-deadbeef";
  await updateApiKey(existing.id, { key: oldKey });
  const issued = await createApiKey("new", machineId);
  const chat = (key) =>
    POST(
      new Request("http://localhost/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: "{}",
      }),
    );
  for (const key of [oldKey, issued.key]) {
    const response = await chat(key);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Missing model");
    expect((await chat(`${key}x`)).status).toBe(401);
  }
});

describe("loadOrCreateSecretFile", () => {
  it("retries reading the winner secret after EEXIST when an empty file is populated concurrently", () => {
    const secretPath = path.join(tempDir, "test-secret");
    const winnerSecret = "b".repeat(64);
    const realReadFileSync = fs.readFileSync;
    const realWriteFileSync = fs.writeFileSync;
    let readsAfterEexist = 0;

    vi.spyOn(fs, "writeFileSync").mockImplementation((target, data, options) => {
      if (target === secretPath && options?.flag === "wx") {
        const err = Object.assign(new Error("EEXIST"), { code: "EEXIST" });
        throw err;
      }
      return realWriteFileSync.call(fs, target, data, options);
    });

    vi.spyOn(fs, "readFileSync").mockImplementation((target, encoding) => {
      if (target === secretPath) {
        readsAfterEexist += 1;
        if (readsAfterEexist <= 2) return "";
        return `${winnerSecret}\n`;
      }
      return realReadFileSync.call(fs, target, encoding);
    });

    const resolved = loadOrCreateSecretFile("test-secret", { dir: tempDir, retryDelayMs: 0 });
    expect(resolved).toBe(winnerSecret);
    expect(fs.existsSync(secretPath)).toBe(false);
  });

  it("refuses to overwrite an empty secret file without wx after EEXIST", () => {
    const secretPath = path.join(tempDir, "test-secret");
    fs.writeFileSync(secretPath, "   \n", { mode: 0o600 });
    expect(() => loadOrCreateSecretFile("test-secret", { dir: tempDir, retryDelayMs: 0 })).toThrow(
      /exists but is empty/,
    );
    expect(fs.readFileSync(secretPath, "utf8")).toBe("   \n");
  });
});
