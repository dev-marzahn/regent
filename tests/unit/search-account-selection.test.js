import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-search-accounts-"));
vi.stubEnv("DATA_DIR", dataDir);

const {
  createProviderConnection,
  deleteProviderConnection,
  getProviderConnections,
  updateSettings,
} = await import("@/lib/db/index.js");
const { handleSearch } = await import("@/sse/handlers/search.js");
await updateSettings({ requireApiKey: false });

const upstream = vi.fn();

beforeEach(() => {
  upstream.mockReset().mockImplementation(async () => Response.json({ output: [] }));
  vi.stubGlobal("fetch", upstream);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const { id } of await getProviderConnections()) await deleteProviderConnection(id);
});

afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const search = (provider) =>
  handleSearch(
    new Request("http://localhost/v1/search", {
      method: "POST",
      body: JSON.stringify({ provider, query: "latest release" }),
    }),
  );
const connect = (provider, name, credentials) =>
  createProviderConnection({ provider, name, authType: "apikey", isActive: true, ...credentials });
const kimiCode = () => connect("kimi", "code", { apiKey: "sk-kimi-code", priority: 1 });
const kimiPlatform = () => connect("kimi", "platform", { apiKey: "sk-platform", priority: 2 });
const accountNamed = async (name) =>
  (await getProviderConnections()).find((account) => account.name === name);

describe("an account whose credential can't search", () => {
  it("is passed over for one that can, and stays as it was", async () => {
    await kimiCode();
    await kimiPlatform();
    const before = await accountNamed("code");

    expect((await search("kimi")).status).toBe(200);

    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.lastCall[1].headers.Authorization).toBe("Bearer sk-platform");
    expect(await accountNamed("code")).toEqual(before);
  });

  it("doesn't hide why the account that can search failed", async () => {
    await kimiCode();
    await kimiPlatform();
    upstream.mockImplementation(async () =>
      Response.json({ error: { message: "slow down" } }, { status: 429 }),
    );

    const response = await search("kimi");

    expect(response.status).toBe(429);
    expect(await response.text()).toContain("slow down");
  });

  it.each([
    ["kimi", { apiKey: "sk-kimi-code" }, "Kimi Platform API key"],
    ["antigravity", { accessToken: "sign-in-without-a-project" }, "projectId"],
  ])("says what a %s search needs when no other exists", async (provider, credentials, need) => {
    await connect(provider, "only", credentials);
    const before = await accountNamed("only");

    const response = await search(provider);

    expect(response.status).toBe(400);
    expect(await response.text()).toContain(need);
    expect(upstream).not.toHaveBeenCalled();
    expect(await accountNamed("only")).toEqual(before);
  });
});
